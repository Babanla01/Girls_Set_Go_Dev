/**
 * products.service.ts
 * ---------------------------------------------------------------------------
 * The admin side of the catalog: creating and editing products.
 *
 *  - MONEY is whole cents everywhere. The database also refuses a bad price.
 *  - A product starts as a DRAFT. It goes ACTIVE (on sale) only when complete: a picture, a price, a way
 *    to reach the customer. ARCHIVED withdraws it; its history stays.
 *  - Two admins can never overwrite each other: every change carries the revision the admin last saw,
 *    and a stale one is refused (409).
 *  - STOCK is never edited here. It is only changed through the stock ledger (stock.service.ts); the
 *    opening stock of a new product is written to that ledger too.
 *  - A sponsor-a-kit is paid for but never shipped, collected or counted.
 *  - Pictures come from the media library's PRODUCTS folder (landscape or square, 600 px or more on
 *    their shortest side) and show up in the picture's "used on" list.
 *  - Every change is audited with ids and field names only.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CmsMediaFolder, Prisma, ShopProductKind, ShopProductStatus, ShopStockMovementType, TrackStatus } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { buildPage, toSkipTake } from '../../common/pagination/pagination';
import type { DbClient } from '../../common/types/db-client';
import { SettingsService } from '../../platform/settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { slugify } from '../cms/media/media.constants';
import { MediaUsageService } from '../cms/media/media-usage.service';
import { RevalidationService } from '../cms/pages/revalidation.service';
import { typedTextProblem } from '../forms/form.constants';
import type { CreateProductDto } from './dto/create-product.dto';
import type { ListProductsQuery } from './dto/list-products.query';
import type { SetProductImagesDto } from './dto/set-images.dto';
import type { SetRelatedDto } from './dto/set-related.dto';
import type { SetProductStatusDto } from './dto/set-status.dto';
import type { UpdateProductDto } from './dto/update-product.dto';
import { adminDetailSelect, adminListSelect, productProblems, toAdminDetail, toAdminListItem } from './product.view';
import { escapeLike } from './search';
import { CATALOG_PAGES_TO_REFRESH, PRODUCT_IMAGE_MIN_SIDE, productPath } from './shop.constants';
import { ShopPreviewTokenService } from './shop-preview-token.service';

const ENTITY = 'shop_product';
const USAGE = 'shop_product';

const isUniqueViolation = (error: unknown): boolean => {
  const e = error as { code?: string; message?: string };
  return e?.code === 'P2002' || /unique constraint|duplicate key/i.test(e?.message ?? '');
};

/** The words the shop's search box looks through. */
export const searchTextOf = (p: { name: string; sku: string; shortDescription: string; labels: string[] }): string =>
  [p.name, p.sku, p.shortDescription, ...p.labels].join(' ').toLowerCase();

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly usage: MediaUsageService,
    private readonly settings: SettingsService,
    private readonly revalidation: RevalidationService,
    private readonly previews: ShopPreviewTokenService,
  ) {}

  private lowDefault(): Promise<number> {
    return this.settings.getValue<number>('shop.low_stock_default');
  }

  // --------------------------------------------------------------- list / detail

  async list(query: ListProductsQuery) {
    const low = await this.lowDefault();
    const where: Prisma.ShopProductWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.q ? { searchText: { contains: escapeLike(query.q) } } : {}),
    };

    if (query.stock === 'sold_out') {
      Object.assign(where, { trackStock: true, stockAvailable: { lte: 0 } });
    } else if (query.stock === 'low') {
      // "Low" compares a product's stock with ITS OWN level (or the shop default): one small query.
      const rows = await this.prisma.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM "shop_products" WHERE "track_stock" AND "stock_available" > 0 AND "stock_available" <= COALESCE("low_stock_at", ${low}::int)`,
      );
      Object.assign(where, { id: { in: rows.map((row) => row.id) } });
    }

    const [total, rows] = await Promise.all([
      this.prisma.shopProduct.count({ where }),
      this.prisma.shopProduct.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query), select: adminListSelect }),
    ]);
    return buildPage(rows.map((row) => toAdminListItem(row, low)), total, query);
  }

  async getOne(id: string) {
    const row = await this.prisma.shopProduct.findUnique({ where: { id }, select: adminDetailSelect });
    if (!row) throw new NotFoundException('Product not found.');
    return { product: toAdminDetail(row, await this.lowDefault()) };
  }

  // --------------------------------------------------------------------- create

  async create(admin: AuthenticatedUser, dto: CreateProductDto, context: RequestContext) {
    const kind = dto.kind ?? ShopProductKind.PHYSICAL;
    const sponsor = kind === ShopProductKind.SPONSOR;

    if (sponsor && (dto.shipsByPost === true || dto.collectable === true || dto.trackStock === true || (dto.initialStock ?? 0) > 0)) {
      throw new BadRequestException('A sponsor-a-kit is never shipped, collected or counted in stock.');
    }
    const trackStock = sponsor ? false : (dto.trackStock ?? true);
    if (!trackStock && (dto.initialStock ?? 0) > 0) throw new BadRequestException('A product that is not counted in stock cannot have an opening stock.');
    if (dto.compareAtCents !== undefined && dto.compareAtCents <= dto.priceCents) throw new BadRequestException('The "was" price must be higher than the price.');
    this.checkTexts(dto);

    const data = {
      name: dto.name,
      sku: dto.sku,
      shortDescription: dto.shortDescription,
      description: dto.description ?? '',
      kind,
      categoryId: dto.categoryId,
      linkedTrackId: dto.linkedTrackId ?? null,
      labels: dto.labels ?? [],
      ageGuidance: dto.ageGuidance ?? null,
      skillLevel: dto.skillLevel ?? null,
      showEnrolledNote: dto.showEnrolledNote ?? false,
      priceCents: dto.priceCents,
      compareAtCents: dto.compareAtCents ?? null,
      stripeTaxCode: dto.stripeTaxCode ?? null,
      shipsByPost: sponsor ? false : (dto.shipsByPost ?? true),
      collectable: sponsor ? false : (dto.collectable ?? false),
      weightGrams: dto.weightGrams ?? null,
      trackStock,
      lowStockAt: dto.lowStockAt ?? null,
      allowNotifyMe: dto.allowNotifyMe ?? true,
      boxContents: dto.boxContents ?? [],
      smallPartsWarning: dto.smallPartsWarning ?? false,
      safetyText: dto.safetyText ?? '',
      teachingNotes: dto.teachingNotes ?? '',
      isFeatured: dto.isFeatured ?? false,
    };

    const base = slugify(dto.name);
    if (!base) throw new BadRequestException('Please use letters or numbers in the name.');

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await this.requireCategoryAndTrack(tx, data.categoryId, data.linkedTrackId);
        const slug = await this.freeSlug(tx, base);

        const created = await tx.shopProduct.create({ data: { ...data, slug, searchText: searchTextOf(data) }, select: { id: true } });
        if (trackStock && (dto.initialStock ?? 0) > 0) {
          await tx.shopStockMovement.create({
            data: { productId: created.id, type: ShopStockMovementType.INITIAL, delta: dto.initialStock!, reason: 'Opening stock', actorId: admin.id },
          });
        }
        await this.audit.record(
          { actorId: admin.id, action: 'shop.product_created', entityType: ENTITY, entityId: created.id, metadata: { kind, initialStock: dto.initialStock ?? 0 }, ipAddress: context.ipAddress },
          tx,
        );
        return created;
      });
      return this.getOne(row.id);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('That SKU (or product address) is already used by another product.');
      throw error;
    }
  }

  // --------------------------------------------------------------------- update

  async update(admin: AuthenticatedUser, id: string, dto: UpdateProductDto, context: RequestContext) {
    const { baseRevision, ...changes } = dto;
    if (Object.values(changes).every((value) => value === undefined)) throw new BadRequestException('Nothing to update.');
    this.checkTexts(changes);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, id);
        const current = await tx.shopProduct.findUniqueOrThrow({ where: { id }, include: { _count: { select: { images: true } } } });
        if (current.revision !== baseRevision) throw new ConflictException('Someone else changed this product. Reload it and try again.');

        const sponsor = current.kind === ShopProductKind.SPONSOR;
        if (sponsor && (changes.shipsByPost === true || changes.collectable === true || changes.trackStock === true)) {
          throw new BadRequestException('A sponsor-a-kit is never shipped, collected or counted in stock.');
        }
        if (changes.trackStock === false && (current.stockOnHand > 0 || current.stockReserved > 0)) {
          throw new ConflictException('Remove the remaining stock first (use a stock correction), then switch off stock counting.');
        }

        const next = {
          name: changes.name ?? current.name,
          sku: changes.sku ?? current.sku,
          shortDescription: changes.shortDescription ?? current.shortDescription,
          labels: changes.labels ?? current.labels,
          priceCents: changes.priceCents ?? current.priceCents,
          compareAtCents: changes.compareAtCents === undefined ? current.compareAtCents : changes.compareAtCents,
          shipsByPost: changes.shipsByPost ?? current.shipsByPost,
          collectable: changes.collectable ?? current.collectable,
        };
        if (next.compareAtCents !== null && next.compareAtCents <= next.priceCents) throw new BadRequestException('The "was" price must be higher than the price.');

        await this.requireCategoryAndTrack(tx, changes.categoryId ?? null, changes.linkedTrackId ?? null);

        if (current.status === ShopProductStatus.ACTIVE) {
          const problems = productProblems({ ...next, kind: current.kind, imageCount: current._count.images });
          if (problems.length > 0) throw new BadRequestException([...problems, 'To remove these, take the product off sale first.']);
        }

        const data: Prisma.ShopProductUncheckedUpdateInput = { revision: { increment: 1 } };
        const changed: string[] = [];
        for (const [key, value] of Object.entries(changes)) {
          if (value === undefined || key === 'displayOrder' && value === current.displayOrder) continue;
          (data as Record<string, unknown>)[key] = value;
          changed.push(key);
        }
        if (['name', 'sku', 'shortDescription', 'labels'].some((key) => changed.includes(key))) data.searchText = searchTextOf(next);

        const updated = await tx.shopProduct.update({ where: { id }, data, select: { id: true, name: true, slug: true, status: true } });
        if (changed.includes('name')) await this.syncImageUsage(tx, id, updated.name);

        await this.audit.record({ actorId: admin.id, action: 'shop.product_updated', entityType: ENTITY, entityId: id, metadata: { changed }, ipAddress: context.ipAddress }, tx);
        return updated;
      });

      this.refresh(result);
      return this.getOne(id);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('That SKU is already used by another product.');
      throw error;
    }
  }

  // --------------------------------------------------------------------- status

  async setStatus(admin: AuthenticatedUser, id: string, dto: SetProductStatusDto, context: RequestContext) {
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const current = await tx.shopProduct.findUniqueOrThrow({ where: { id }, include: { _count: { select: { images: true } } } });
      if (current.revision !== dto.baseRevision) throw new ConflictException('Someone else changed this product. Reload it and try again.');
      if (current.status === dto.status) throw new ConflictException(`This product is already ${dto.status.toLowerCase()}.`);

      if (dto.status === ShopProductStatus.ACTIVE) {
        const problems = productProblems({ ...current, imageCount: current._count.images });
        if (problems.length > 0) throw new BadRequestException(['This product is not ready to go on sale yet.', ...problems]);
      }

      const updated = await tx.shopProduct.update({
        where: { id },
        data: { status: dto.status, revision: { increment: 1 }, ...(dto.status === ShopProductStatus.ACTIVE ? { publishedAt: current.publishedAt ?? new Date() } : {}) },
        select: { id: true, name: true, slug: true, status: true },
      });
      await this.audit.record(
        { actorId: admin.id, action: 'shop.product_status_changed', entityType: ENTITY, entityId: id, previousValue: { status: current.status }, newValue: { status: dto.status }, ipAddress: context.ipAddress },
        tx,
      );
      return updated;
    });

    this.refresh(result, true);
    return this.getOne(id);
  }

  // --------------------------------------------------------------------- images

  async setImages(admin: AuthenticatedUser, id: string, dto: SetProductImagesDto, context: RequestContext) {
    const assetIds = dto.images.map((image) => image.assetId);
    if (new Set(assetIds).size !== assetIds.length) throw new BadRequestException('The same picture is listed twice.');
    for (const image of dto.images) {
      const problem = image.caption ? typedTextProblem('A caption', image.caption, false) : null;
      if (problem) throw new BadRequestException(problem);
    }

    const result = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const current = await tx.shopProduct.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, slug: true, status: true, revision: true } });
      if (current.revision !== dto.baseRevision) throw new ConflictException('Someone else changed this product. Reload it and try again.');
      if (current.status === ShopProductStatus.ACTIVE && dto.images.length === 0) throw new BadRequestException('A product on sale needs at least one picture.');

      const assets = await this.usage.requireAssets(assetIds, tx);
      for (const assetId of assetIds) {
        const asset = assets.get(assetId);
        if (!asset || asset.folder !== CmsMediaFolder.PRODUCTS) throw new BadRequestException('Choose pictures from the Products folder of the media library.');
        if (Math.min(asset.width, asset.height) < PRODUCT_IMAGE_MIN_SIDE) {
          throw new BadRequestException(`Each product picture must be at least ${PRODUCT_IMAGE_MIN_SIDE} px on its shortest side.`);
        }
      }

      await tx.shopProductImage.deleteMany({ where: { productId: id } });
      if (dto.images.length > 0) {
        await tx.shopProductImage.createMany({ data: dto.images.map((image, position) => ({ productId: id, position, assetId: image.assetId, caption: image.caption ?? '' })) });
      }
      await this.usage.replaceFor(USAGE, id, `Product: ${current.name}`, assetIds.map((assetId, index) => ({ field: `image-${index}`, assetId })), tx);
      await tx.shopProduct.update({ where: { id }, data: { revision: { increment: 1 } } });
      await this.audit.record({ actorId: admin.id, action: 'shop.product_images_changed', entityType: ENTITY, entityId: id, metadata: { count: dto.images.length }, ipAddress: context.ipAddress }, tx);
      return current;
    });

    this.refresh(result);
    return this.getOne(id);
  }

  // -------------------------------------------------------------------- related

  async setRelated(admin: AuthenticatedUser, id: string, dto: SetRelatedDto, context: RequestContext) {
    if (dto.ids.includes(id)) throw new BadRequestException('A product cannot be an add-on of itself.');

    const result = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const current = await tx.shopProduct.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, slug: true, status: true, revision: true } });
      if (current.revision !== dto.baseRevision) throw new ConflictException('Someone else changed this product. Reload it and try again.');

      const found = await tx.shopProduct.count({ where: { id: { in: dto.ids } } });
      if (found !== dto.ids.length) throw new BadRequestException('One of the add-on products does not exist.');

      await tx.shopProductLink.deleteMany({ where: { productId: id } });
      if (dto.ids.length > 0) await tx.shopProductLink.createMany({ data: dto.ids.map((relatedId, position) => ({ productId: id, relatedId, position })) });
      await tx.shopProduct.update({ where: { id }, data: { revision: { increment: 1 } } });
      await this.audit.record({ actorId: admin.id, action: 'shop.product_related_changed', entityType: ENTITY, entityId: id, metadata: { count: dto.ids.length }, ipAddress: context.ipAddress }, tx);
      return current;
    });

    this.refresh(result);
    return this.getOne(id);
  }

  // --------------------------------------------------------------------- delete

  /** Deletes a DRAFT that never had stock. Anything else is archived instead (its history stays). */
  async remove(admin: AuthenticatedUser, id: string, context: RequestContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const current = await tx.shopProduct.findUniqueOrThrow({ where: { id }, select: { status: true, _count: { select: { movements: true } } } });
      if (current.status !== ShopProductStatus.DRAFT) throw new ConflictException('Only a draft can be deleted. Archive this product instead.');
      if (current._count.movements > 0) throw new ConflictException('This product has stock history, so it cannot be deleted. Archive it instead.');

      await this.usage.removeFor(USAGE, id, tx);
      await tx.shopProduct.delete({ where: { id } });
      await this.audit.record({ actorId: admin.id, action: 'shop.product_deleted', entityType: ENTITY, entityId: id, ipAddress: context.ipAddress }, tx);
    });
  }

  // -------------------------------------------------------------------- preview

  async previewLink(id: string) {
    const exists = await this.prisma.shopProduct.count({ where: { id } });
    if (!exists) throw new NotFoundException('Product not found.');
    const { token, expiresAt } = this.previews.create(id);
    return { token, expiresAt, path: `/api/v1/public/shop/preview/${token}` };
  }

  // -------------------------------------------------------------------- helpers

  private checkTexts(input: object): void {
    const fields = input as Record<string, unknown>;
    const lines: [string, unknown][] = [['The name', fields.name], ['The short description', fields.shortDescription]];
    const blocks: [string, unknown][] = [['The description', fields.description], ['The safety text', fields.safetyText], ['The teaching notes', fields.teachingNotes]];
    for (const [label, value] of lines) {
      const problem = typeof value === 'string' ? typedTextProblem(label, value, false) : null;
      if (problem) throw new BadRequestException(problem);
    }
    for (const [label, value] of blocks) {
      const problem = typeof value === 'string' ? typedTextProblem(label, value, true) : null;
      if (problem) throw new BadRequestException(problem);
    }
    for (const [label, list] of [['A label', fields.labels], ['A box item', fields.boxContents]] as [string, unknown][]) {
      for (const item of Array.isArray(list) ? list : []) {
        const problem = typeof item === 'string' ? typedTextProblem(label, item, false) : null;
        if (problem) throw new BadRequestException(problem);
      }
    }
  }

  private async requireCategoryAndTrack(db: DbClient, categoryId: string | null, trackId: string | null): Promise<void> {
    if (categoryId && !(await db.shopCategory.count({ where: { id: categoryId } }))) throw new BadRequestException('That category does not exist.');
    if (trackId) {
      const track = await db.track.findUnique({ where: { id: trackId }, select: { status: true } });
      if (!track) throw new BadRequestException('That track does not exist.');
      if (track.status !== TrackStatus.ACTIVE) throw new BadRequestException('That track is archived.');
    }
  }

  private async freeSlug(db: DbClient, base: string): Promise<string> {
    const taken = new Set((await db.shopProduct.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((row) => row.slug));
    let slug = base;
    for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
    return slug;
  }

  private async syncImageUsage(db: DbClient, id: string, name: string): Promise<void> {
    const images = await db.shopProductImage.findMany({ where: { productId: id }, orderBy: { position: 'asc' }, select: { position: true, assetId: true } });
    await this.usage.replaceFor(USAGE, id, `Product: ${name}`, images.map((image) => ({ field: `image-${image.position}`, assetId: image.assetId })), db);
  }

  /** Asks the public website to refresh the shop pages, when the change is visible to visitors. */
  private refresh(product: { slug: string; status: ShopProductStatus }, statusChanged = false): void {
    if (product.status === ShopProductStatus.ACTIVE || statusChanged) {
      void this.revalidation.pagesChanged([...CATALOG_PAGES_TO_REFRESH, productPath(product.slug)]);
    }
  }

  /** Takes turns with anyone else changing this product; 404 if it does not exist. */
  private async lock(tx: DbClient, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "shop_products" WHERE id = ${id}::uuid FOR UPDATE`);
    if (rows.length === 0) throw new NotFoundException('Product not found.');
  }
}