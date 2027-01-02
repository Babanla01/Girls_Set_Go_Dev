/**
 * promo.service.ts
 * ---------------------------------------------------------------------------
 * Promo codes: percentage off, a fixed amount off, or free shipping. (No gift codes: nothing here stores money.)
 * MONEY IS WHOLE CENTS.
 *
 * FOR CUSTOMERS  resolve(): finds a code and checks it is usable (exists, active, started, not ended, not fully used,
 *                not already used by this email). A code that does not exist and one that is paused give the same
 *                answer. The discount itself is worked out by cart.service.ts, on the server, from this rule.
 * FOR ADMINS     create / change / list / see a code with its usage and savings / delete an unused one.
 *
 * What an admin can never do: change the text of a code, change what it does once anyone has used it, delete a code
 * that has been used (pause it instead). The database enforces all three as well.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../../auth/auth.types';
import { AuditService } from '../../../common/audit/audit.service';
import { buildPage, toSkipTake } from '../../../common/pagination/pagination';
import { escapeLike } from '../../../common/search/escape-like';
import { PrismaService } from '../../../prisma/prisma.service';
import type { CreatePromoDto, ListPromosQuery, UpdatePromoDto } from './dto/promo.dto';
import { PROMO_CODE_PATTERN, PromoRule, normalisePromoCode, promoLabel } from './promo.rules';

const ENTITY = 'shop_promo_code';

export interface PromoIssue {
  code: 'PROMO_INVALID';
  message: string;
}

const invalid = (message = "That code isn't valid."): { issue: PromoIssue } => ({ issue: { code: 'PROMO_INVALID', message } });

type PromoState = 'active' | 'paused' | 'scheduled' | 'ended';
const stateOf = (promo: { active: boolean; startsAt: Date | null; endsAt: Date | null }, now = new Date()): PromoState =>
  !promo.active ? 'paused' : promo.startsAt && promo.startsAt > now ? 'scheduled' : promo.endsAt && promo.endsAt <= now ? 'ended' : 'active';

const isUniqueViolation = (error: unknown): boolean => {
  const e = error as { code?: string; message?: string };
  return e?.code === 'P2002' || /unique constraint|duplicate key/i.test(e?.message ?? '');
};

@Injectable()
export class PromoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- customers

  async resolve(rawCode: string, email?: string): Promise<{ rule: PromoRule } | { issue: PromoIssue }> {
    const code = normalisePromoCode(rawCode);
    if (!PROMO_CODE_PATTERN.test(code)) return invalid();

    const promo = await this.prisma.shopPromoCode.findUnique({
      where: { code },
      include: { products: { select: { productId: true } }, categories: { select: { categoryId: true } } },
    });
    if (!promo || !promo.active) return invalid();

    const now = new Date();
    if (promo.startsAt && promo.startsAt > now) return invalid("This code isn't valid yet.");
    if (promo.endsAt && promo.endsAt <= now) return invalid('This code has expired.');

    if (promo.maxUses !== null) {
      const used = await this.prisma.shopPromoRedemption.count({ where: { promoId: promo.id, status: { in: ['HELD', 'USED'] } } });
      if (used >= promo.maxUses) return invalid('This code has been fully used.');
    }
    if (promo.oncePerEmail && email) {
      const mine = await this.prisma.shopPromoRedemption.count({ where: { promoId: promo.id, email: email.toLowerCase(), status: { in: ['HELD', 'USED'] } } });
      if (mine > 0) return invalid('You have already used this code.');
    }

    return {
      rule: {
        id: promo.id,
        code: promo.code,
        kind: promo.kind,
        percentOff: promo.percentOff,
        amountOffCents: promo.amountOffCents,
        minSubtotalCents: promo.minSubtotalCents,
        restricted: promo.restricted,
        productIds: new Set(promo.products.map((p) => p.productId)),
        categoryIds: new Set(promo.categories.map((c) => c.categoryId)),
      },
    };
  }

  // -------------------------------------------------------------------- admin

  async create(admin: AuthenticatedUser, dto: CreatePromoDto, context: RequestContext) {
    this.checkKind(dto.kind, dto.percentOff ?? null, dto.amountOffCents ?? null);
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    this.checkDates(startsAt, endsAt);
    if (endsAt && endsAt <= new Date()) throw new BadRequestException('The end date is already in the past.');
    const productIds = dto.productIds ?? [];
    const categoryIds = dto.categoryIds ?? [];
    this.checkScope(dto.restricted ?? false, productIds, categoryIds);
    await this.requireScope(productIds, categoryIds);

    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const created = await tx.shopPromoCode.create({
          data: {
            code: dto.code,
            description: dto.description ?? '',
            kind: dto.kind,
            percentOff: dto.percentOff ?? null,
            amountOffCents: dto.amountOffCents ?? null,
            minSubtotalCents: dto.minSubtotalCents ?? null,
            startsAt,
            endsAt,
            maxUses: dto.maxUses ?? null,
            oncePerEmail: dto.oncePerEmail ?? false,
            active: dto.active ?? true,
            restricted: dto.restricted ?? false,
            createdById: admin.id,
          },
          select: { id: true },
        });
        if (productIds.length) await tx.shopPromoCodeProduct.createMany({ data: productIds.map((productId) => ({ promoId: created.id, productId })) });
        if (categoryIds.length) await tx.shopPromoCodeCategory.createMany({ data: categoryIds.map((categoryId) => ({ promoId: created.id, categoryId })) });
        await this.audit.record({ actorId: admin.id, action: 'shop.promo_created', entityType: ENTITY, entityId: created.id, metadata: { code: dto.code, kind: dto.kind }, ipAddress: context.ipAddress }, tx);
        return created.id;
      });
      return this.getOne(id);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A code with that text already exists.');
      throw error;
    }
  }

  async update(admin: AuthenticatedUser, id: string, dto: UpdatePromoDto, context: RequestContext) {
    const { baseRevision, productIds, categoryIds, ...fields } = dto;
    if (Object.values(fields).every((value) => value === undefined) && productIds === undefined && categoryIds === undefined) throw new BadRequestException('Nothing to update.');

    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "shop_promo_codes" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`);
      if (rows.length === 0) throw new NotFoundException('Promo code not found.');
      const current = await tx.shopPromoCode.findUniqueOrThrow({ where: { id }, include: { products: true, categories: true } });
      if (current.revision !== baseRevision) throw new ConflictException('Someone else changed this code. Reload it and try again.');

      const kind = fields.kind ?? current.kind;
      const percentOff = fields.percentOff === undefined ? (fields.kind && fields.kind !== current.kind ? null : current.percentOff) : fields.percentOff;
      const amountOffCents = fields.amountOffCents === undefined ? (fields.kind && fields.kind !== current.kind ? null : current.amountOffCents) : fields.amountOffCents;
      this.checkKind(kind, percentOff, amountOffCents);

      const changesWhatItDoes = kind !== current.kind || percentOff !== current.percentOff || amountOffCents !== current.amountOffCents;
      if (changesWhatItDoes && (await tx.shopPromoRedemption.count({ where: { promoId: id } })) > 0) {
        throw new ConflictException('This code has been used, so what it does cannot change. Pause it and create a new code instead.');
      }

      const startsAt = fields.startsAt === undefined ? current.startsAt : fields.startsAt === null ? null : new Date(fields.startsAt);
      const endsAt = fields.endsAt === undefined ? current.endsAt : fields.endsAt === null ? null : new Date(fields.endsAt);
      this.checkDates(startsAt, endsAt);

      const restricted = fields.restricted ?? current.restricted;
      // Turning "only certain products" off clears the chosen products and categories (unless some were sent with it,
      // which is a contradiction and is refused below).
      const nextProducts = restricted ? (productIds ?? current.products.map((p) => p.productId)) : (productIds ?? []);
      const nextCategories = restricted ? (categoryIds ?? current.categories.map((c) => c.categoryId)) : (categoryIds ?? []);
      this.checkScope(restricted, nextProducts, nextCategories);
      if (productIds !== undefined || categoryIds !== undefined) await this.requireScope(productIds ?? [], categoryIds ?? []);

      await tx.shopPromoCode.update({
        where: { id },
        data: {
          kind,
          percentOff,
          amountOffCents,
          startsAt,
          endsAt,
          restricted,
          revision: { increment: 1 },
          ...(fields.description !== undefined ? { description: fields.description } : {}),
          ...(fields.minSubtotalCents !== undefined ? { minSubtotalCents: fields.minSubtotalCents } : {}),
          ...(fields.maxUses !== undefined ? { maxUses: fields.maxUses } : {}),
          ...(fields.oncePerEmail !== undefined ? { oncePerEmail: fields.oncePerEmail } : {}),
          ...(fields.active !== undefined ? { active: fields.active } : {}),
        },
      });
      if (productIds !== undefined || !restricted) {
        await tx.shopPromoCodeProduct.deleteMany({ where: { promoId: id } });
        if (restricted && nextProducts.length) await tx.shopPromoCodeProduct.createMany({ data: nextProducts.map((productId) => ({ promoId: id, productId })) });
      }
      if (categoryIds !== undefined || !restricted) {
        await tx.shopPromoCodeCategory.deleteMany({ where: { promoId: id } });
        if (restricted && nextCategories.length) await tx.shopPromoCodeCategory.createMany({ data: nextCategories.map((categoryId) => ({ promoId: id, categoryId })) });
      }
      const changed = [...Object.entries(fields).filter(([, v]) => v !== undefined).map(([k]) => k), ...(productIds !== undefined ? ['productIds'] : []), ...(categoryIds !== undefined ? ['categoryIds'] : [])];
      await this.audit.record({ actorId: admin.id, action: 'shop.promo_updated', entityType: ENTITY, entityId: id, metadata: { code: current.code, changed }, ipAddress: context.ipAddress }, tx);
    });
    return this.getOne(id);
  }

  async remove(admin: AuthenticatedUser, id: string, context: RequestContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const promo = await tx.shopPromoCode.findUnique({ where: { id }, select: { code: true, _count: { select: { redemptions: true, checkouts: true, orders: true } } } });
      if (!promo) throw new NotFoundException('Promo code not found.');
      if (promo._count.redemptions + promo._count.checkouts + promo._count.orders > 0) throw new ConflictException('This code has been used, so it cannot be deleted. Pause it instead.');
      await tx.shopPromoCode.delete({ where: { id } });
      await this.audit.record({ actorId: admin.id, action: 'shop.promo_deleted', entityType: ENTITY, entityId: id, metadata: { code: promo.code }, ipAddress: context.ipAddress }, tx);
    });
  }

  async list(query: ListPromosQuery) {
    const now = new Date();
    const stateWhere: Prisma.ShopPromoCodeWhereInput =
      query.state === 'paused' ? { active: false }
      : query.state === 'scheduled' ? { active: true, startsAt: { gt: now } }
      : query.state === 'ended' ? { active: true, endsAt: { lte: now } }
      : query.state === 'active' ? { active: true, OR: [{ startsAt: null }, { startsAt: { lte: now } }], AND: [{ OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] }
      : {};
    const where: Prisma.ShopPromoCodeWhereInput = {
      ...stateWhere,
      ...(query.q ? { OR: [{ code: { contains: escapeLike(query.q.toUpperCase()) } }, { description: { contains: escapeLike(query.q), mode: 'insensitive' } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.shopPromoCode.count({ where }),
      this.prisma.shopPromoCode.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query) }),
    ]);
    const usage = await this.usageFor(rows.map((row) => row.id));
    return buildPage(rows.map((row) => this.summary(row, usage.get(row.id), now)), total, query);
  }

  async getOne(id: string) {
    const promo = await this.prisma.shopPromoCode.findUnique({
      where: { id },
      include: { products: { include: { product: { select: { id: true, name: true, sku: true } } } }, categories: { include: { category: { select: { id: true, name: true } } } } },
    });
    if (!promo) throw new NotFoundException('Promo code not found.');
    const [usage, recent] = await Promise.all([
      this.usageFor([id]),
      this.prisma.shopPromoRedemption.findMany({ where: { promoId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    const orders = recent.length ? await this.prisma.shopOrder.findMany({ where: { id: { in: recent.flatMap((r) => (r.orderId ? [r.orderId] : [])) } }, select: { id: true, orderNumber: true } }) : [];
    const numbers = new Map(orders.map((o) => [o.id, o.orderNumber]));
    return {
      promo: {
        ...this.summary(promo, usage.get(id)),
        revision: promo.revision,
        scope: {
          restricted: promo.restricted,
          products: promo.products.map((p) => ({ id: p.product.id, name: p.product.name, sku: p.product.sku })),
          categories: promo.categories.map((c) => ({ id: c.category.id, name: c.category.name })),
        },
        recentUses: recent.map((r) => ({ email: r.email, status: r.status, savedCents: r.savedCents, orderNumber: r.orderId ? (numbers.get(r.orderId) ?? null) : null, at: r.createdAt })),
      },
    };
  }

  // ------------------------------------------------------------------ helpers

  private summary(
    row: { id: string; code: string; description: string; kind: PromoRule['kind']; percentOff: number | null; amountOffCents: number | null; minSubtotalCents: number | null; startsAt: Date | null; endsAt: Date | null; maxUses: number | null; oncePerEmail: boolean; active: boolean; restricted: boolean; createdAt: Date },
    usage: { used: number; held: number; savedCents: number } | undefined,
    now = new Date(),
  ) {
    const used = usage?.used ?? 0;
    const held = usage?.held ?? 0;
    return {
      id: row.id,
      code: row.code,
      description: row.description,
      kind: row.kind,
      label: promoLabel(row),
      percentOff: row.percentOff,
      amountOffCents: row.amountOffCents,
      minSubtotalCents: row.minSubtotalCents,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      maxUses: row.maxUses,
      oncePerEmail: row.oncePerEmail,
      restricted: row.restricted,
      active: row.active,
      state: stateOf(row, now),
      usage: { used, held, remaining: row.maxUses === null ? null : Math.max(0, row.maxUses - used - held), savedCents: usage?.savedCents ?? 0 },
      createdAt: row.createdAt,
    };
  }

  private async usageFor(ids: string[]): Promise<Map<string, { used: number; held: number; savedCents: number }>> {
    const map = new Map<string, { used: number; held: number; savedCents: number }>();
    if (ids.length === 0) return map;
    const groups = await this.prisma.shopPromoRedemption.groupBy({ by: ['promoId', 'status'], where: { promoId: { in: ids } }, _count: { _all: true }, _sum: { savedCents: true } });
    for (const group of groups) {
      const entry = map.get(group.promoId) ?? { used: 0, held: 0, savedCents: 0 };
      if (group.status === 'USED') {
        entry.used += group._count._all;
        entry.savedCents += group._sum.savedCents ?? 0;
      }
      if (group.status === 'HELD') entry.held += group._count._all;
      map.set(group.promoId, entry);
    }
    return map;
  }

  private checkKind(kind: PromoRule['kind'], percentOff: number | null, amountOffCents: number | null): void {
    if (kind === 'PERCENT' && (percentOff === null || amountOffCents !== null)) throw new BadRequestException('A percentage code needs a percentage (1 to 100) and no amount.');
    if (kind === 'FIXED' && (amountOffCents === null || percentOff !== null)) throw new BadRequestException('A fixed-amount code needs an amount (at least 50 cents) and no percentage.');
    if (kind === 'FREE_SHIPPING' && (percentOff !== null || amountOffCents !== null)) throw new BadRequestException('A free-shipping code has no percentage or amount.');
  }

  private checkDates(startsAt: Date | null, endsAt: Date | null): void {
    if (startsAt && endsAt && endsAt <= startsAt) throw new BadRequestException('The end date must be after the start date.');
  }

  private checkScope(restricted: boolean, productIds: string[], categoryIds: string[]): void {
    if (restricted && productIds.length + categoryIds.length === 0) throw new BadRequestException('Choose at least one product or category, or turn off "only certain products".');
    if (!restricted && productIds.length + categoryIds.length > 0) throw new BadRequestException('Products or categories were chosen, but "only certain products" is off.');
  }

  private async requireScope(productIds: string[], categoryIds: string[]): Promise<void> {
    if (productIds.length && (await this.prisma.shopProduct.count({ where: { id: { in: productIds } } })) !== productIds.length) throw new BadRequestException('One of the chosen products does not exist.');
    if (categoryIds.length && (await this.prisma.shopCategory.count({ where: { id: { in: categoryIds } } })) !== categoryIds.length) throw new BadRequestException('One of the chosen categories does not exist.');
  }
}