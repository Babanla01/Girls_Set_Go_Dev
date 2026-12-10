/**
 * catalog.service.ts
 * ---------------------------------------------------------------------------
 * What visitors see: the shop page, one product, the shop's display settings.
 *
 *  - NOTHING is visible until the setting shop.enabled is on, and only ACTIVE products are ever shown.
 *    A draft or archived product is "not found" - never a hint that it exists.
 *  - The shop page supports filters (category, track, age, skill, price range, in stock), search, sorting
 *    and paging, and returns the COUNTS for each filter (each count ignores that filter's own choice, so
 *    the visitor sees what choosing it would give). One small query per filter, run together.
 *  - Exact stock never leaves the admin area: the public sees IN_STOCK, LOW_STOCK (with the number left)
 *    or SOLD_OUT.
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ShopAgeGuidance, ShopProductStatus, ShopSkillLevel } from '@prisma/client';

import { buildPage, toSkipTake } from '../../common/pagination/pagination';
import { SettingsService } from '../../platform/settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { PublicProductsQuery } from './dto/public-products.query';
import { productCardSelect, productDetailSelect, toProductCard, toProductDetail } from './product.view';
import { escapeLike } from './search';
import { AGE_LABELS, SKILL_LABELS } from './shop.constants';
import { ShopPreviewTokenService } from './shop-preview-token.service';

const NOT_OPEN = 'The shop is not open yet.';

@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly previews: ShopPreviewTokenService,
  ) {}

  // -------------------------------------------------------------------- config

  /** The display rules of the shop (always available, so the website knows whether to show the shop). */
  async config() {
    const s = await this.settings.getGroup('shop');
    return {
      open: s['shop.enabled'] as boolean,
      currency: 'USD',
      shipping: {
        flatCents: s['shop.shipping_flat_cents'] as number,
        freeOverCents: s['shop.free_shipping_over_cents'] as number | null,
        dispatch: { minDays: s['shop.dispatch_days_min'] as number, maxDays: s['shop.dispatch_days_max'] as number },
        shipOutsideUs: s['shop.ship_outside_us'] as boolean,
        collect: { enabled: s['shop.collect_enabled'] as boolean, label: s['shop.collect_label'] as string },
      },
      whatsapp: {
        enabled: (s['shop.whatsapp_enabled'] as boolean) && Boolean(s['shop.whatsapp_number']),
        number: (s['shop.whatsapp_number'] as string | null) ?? null,
        message: s['shop.whatsapp_message'] as string,
        replyText: s['shop.whatsapp_reply_text'] as string,
      },
      lowStockDefault: s['shop.low_stock_default'] as number,
    };
  }

  // ---------------------------------------------------------------------- list

  async list(query: PublicProductsQuery) {
    const settings = await this.settings.getGroup('shop');
    if (!settings['shop.enabled']) throw new NotFoundException(NOT_OPEN);
    const low = settings['shop.low_stock_default'] as number;

    type Filter = 'category' | 'trackId' | 'age' | 'skill' | 'price' | 'inStock' | 'q';
    const whereWithout = (omit?: Filter): Prisma.ShopProductWhereInput => ({
      status: ShopProductStatus.ACTIVE,
      ...(query.category && omit !== 'category' ? { category: { slug: query.category } } : {}),
      ...(query.trackId && omit !== 'trackId' ? { linkedTrackId: query.trackId } : {}),
      ...(query.age && omit !== 'age' ? { ageGuidance: query.age } : {}),
      ...(query.skill && omit !== 'skill' ? { skillLevel: query.skill } : {}),
      ...(omit !== 'price' && (query.minCents !== undefined || query.maxCents !== undefined)
        ? { priceCents: { ...(query.minCents !== undefined ? { gte: query.minCents } : {}), ...(query.maxCents !== undefined ? { lte: query.maxCents } : {}) } }
        : {}),
      ...(query.inStock && omit !== 'inStock' ? { OR: [{ trackStock: false }, { stockAvailable: { gt: 0 } }] } : {}),
      ...(query.q && omit !== 'q' ? { searchText: { contains: escapeLike(query.q) } } : {}),
    });

    const where = whereWithout();
    const orderBy: Prisma.ShopProductOrderByWithRelationInput[] =
      query.sort === 'price_asc' ? [{ priceCents: 'asc' }, { id: 'asc' }]
      : query.sort === 'price_desc' ? [{ priceCents: 'desc' }, { id: 'asc' }]
      : query.sort === 'newest' ? [{ publishedAt: 'desc' }, { id: 'asc' }]
      : query.sort === 'name' ? [{ name: 'asc' }, { id: 'asc' }]
      : [{ isFeatured: 'desc' }, { displayOrder: 'asc' }, { publishedAt: 'desc' }, { id: 'asc' }];

    const active = { status: ShopProductStatus.ACTIVE };
    const [total, rows, categories, byCategory, byTrack, byAge, bySkill, inStockCount, price] = await Promise.all([
      this.prisma.shopProduct.count({ where }),
      this.prisma.shopProduct.findMany({ where, orderBy, ...toSkipTake(query), select: productCardSelect }),
      this.prisma.shopCategory.findMany({ orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, slug: true } }),
      this.prisma.shopProduct.groupBy({ by: ['categoryId'], where: whereWithout('category'), _count: { _all: true } }),
      this.prisma.shopProduct.groupBy({ by: ['linkedTrackId'], where: { ...whereWithout('trackId'), linkedTrackId: { not: null } }, _count: { _all: true } }),
      this.prisma.shopProduct.groupBy({ by: ['ageGuidance'], where: { ...whereWithout('age'), ageGuidance: { not: null } }, _count: { _all: true } }),
      this.prisma.shopProduct.groupBy({ by: ['skillLevel'], where: { ...whereWithout('skill'), skillLevel: { not: null } }, _count: { _all: true } }),
      this.prisma.shopProduct.count({ where: { AND: [whereWithout('inStock'), { OR: [{ trackStock: false }, { stockAvailable: { gt: 0 } }] }] } }),
      this.prisma.shopProduct.aggregate({ where: active, _min: { priceCents: true }, _max: { priceCents: true } }),
    ]);

    const trackIds = [...new Set([...rows.map((row) => row.linkedTrackId), ...byTrack.map((row) => row.linkedTrackId)].filter((id): id is string => id !== null))];
    const tracks = trackIds.length ? await this.prisma.track.findMany({ where: { id: { in: trackIds } }, select: { id: true, name: true } }) : [];
    const trackName = new Map(tracks.map((track) => [track.id, track.name]));
    const count = <T>(groups: { _count: { _all: number } }[], pick: (g: never) => T, key: T) => groups.find((g) => pick(g as never) === key)?._count._all ?? 0;

    return {
      ...buildPage(rows.map((row) => toProductCard(row, row.linkedTrackId ? (trackName.get(row.linkedTrackId) ?? null) : null, low)), total, query),
      facets: {
        categories: categories.map((c) => ({ slug: c.slug, name: c.name, count: count(byCategory, (g: { categoryId: string }) => g.categoryId, c.id) })),
        tracks: byTrack.map((g) => ({ id: g.linkedTrackId as string, name: trackName.get(g.linkedTrackId as string) ?? 'Track', count: g._count._all })).sort((a, b) => a.name.localeCompare(b.name)),
        ages: (Object.keys(AGE_LABELS) as ShopAgeGuidance[]).map((key) => ({ key, label: AGE_LABELS[key], count: count(byAge, (g: { ageGuidance: ShopAgeGuidance }) => g.ageGuidance, key) })),
        skills: (Object.keys(SKILL_LABELS) as ShopSkillLevel[]).map((key) => ({ key, label: SKILL_LABELS[key], count: count(bySkill, (g: { skillLevel: ShopSkillLevel }) => g.skillLevel, key) })),
        price: { minCents: price._min.priceCents, maxCents: price._max.priceCents },
        inStock: inStockCount,
      },
    };
  }

  // -------------------------------------------------------------------- detail

  async detail(slug: string) {
    const settings = await this.settings.getGroup('shop');
    if (!settings['shop.enabled']) throw new NotFoundException(NOT_OPEN);

    const row = await this.prisma.shopProduct.findFirst({ where: { slug, status: ShopProductStatus.ACTIVE }, select: productDetailSelect });
    if (!row) throw new NotFoundException('Product not found.');
    return { product: await this.present(row, settings) };
  }

  /** A product seen through an admin's preview link: works for drafts, and even before the shop is open. */
  async preview(token: string) {
    const id = this.previews.verify(token);
    if (!id) throw new NotFoundException('This preview link is not valid or has expired.');

    const row = await this.prisma.shopProduct.findUnique({ where: { id }, select: productDetailSelect });
    if (!row) throw new NotFoundException('Product not found.');
    return { product: await this.present(row, await this.settings.getGroup('shop')), preview: true };
  }

  async categories() {
    const settings = await this.settings.getGroup('shop');
    if (!settings['shop.enabled']) throw new NotFoundException(NOT_OPEN);
    const [categories, counts] = await Promise.all([
      this.prisma.shopCategory.findMany({ orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, slug: true } }),
      this.prisma.shopProduct.groupBy({ by: ['categoryId'], where: { status: ShopProductStatus.ACTIVE }, _count: { _all: true } }),
    ]);
    return { categories: categories.map((c) => ({ slug: c.slug, name: c.name, count: counts.find((g) => g.categoryId === c.id)?._count._all ?? 0 })) };
  }

  private async present(row: Prisma.ShopProductGetPayload<{ select: typeof productDetailSelect }>, settings: Record<string, unknown>) {
    const ids = [row.linkedTrackId, ...row.relatedTo.map((link) => link.related.linkedTrackId)].filter((id): id is string => id !== null);
    const tracks = ids.length ? await this.prisma.track.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } }) : [];
    const trackNames = new Map(tracks.map((track) => [track.id, track.name]));
    return toProductDetail(row, { trackName: row.linkedTrackId ? (trackNames.get(row.linkedTrackId) ?? null) : null, trackNames, settings });
  }
}