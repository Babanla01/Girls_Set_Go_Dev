/**
 * stats.service.ts
 * ---------------------------------------------------------------------------
 * The numbers on the shop's admin dashboard. Admin only. MONEY IS WHOLE CENTS.
 *
 *   toFulfil         paid orders still waiting to be packed (not fully refunded), and how long the oldest has waited
 *   revenue          for the month: items + shipping - discounts - refunds of the orders PLACED that month, in whole
 *                    cents. Sales tax is NOT revenue and is left out (it is $0.00 today). Refunds are subtracted in
 *                    full, from the month the order was placed. (When sales tax is switched on, revisit how a refund's
 *                    tax share is treated.)
 *   lowStock         active products at or below their "low stock" level, and ones that are sold out
 *   sponsoredKits    "sponsor a kit" units sold (orders that were not fully refunded): this month and in total
 *   needsReview      orders flagged for a person to look at;  pendingRefunds  refunds waiting for the provider
 * "Months" start at midnight on the 1st in Chicago time (the programme's time zone).
 */
import { Injectable } from '@nestjs/common';
import { Prisma, ShopFulfilmentStatus, ShopPaymentStatus, ShopProductStatus, ShopRefundStatus } from '@prisma/client';

import { SettingsService } from '../../../platform/settings/settings.service';
import { PrismaService } from '../../../prisma/prisma.service';

const ZONE = 'America/Chicago';
const DAY = 86_400_000;

@Injectable()
export class StatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async dashboard() {
    const lowDefault = await this.settings.getValue<number>('shop.low_stock_default');

    const [bounds] = await this.prisma.$queryRaw<{ this_start: Date; last_start: Date }[]>(Prisma.sql`
      SELECT (date_trunc('month', now() AT TIME ZONE ${ZONE}) AT TIME ZONE ${ZONE}) AS this_start,
             ((date_trunc('month', now() AT TIME ZONE ${ZONE}) - interval '1 month') AT TIME ZONE ${ZONE}) AS last_start`);

    const waiting = { fulfilmentStatus: ShopFulfilmentStatus.PENDING, paymentStatus: { not: ShopPaymentStatus.REFUNDED } };
    const net = (from: Date, to: Date | null) =>
      this.prisma.$queryRaw<{ cents: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(GREATEST(0, "subtotal_cents" + "shipping_cents" - "discount_cents" - "refunded_cents")), 0)::int AS cents
          FROM "shop_orders" WHERE "placed_at" >= ${from} ${to ? Prisma.sql`AND "placed_at" < ${to}` : Prisma.empty}`);
    const sponsored = (from: Date | null) =>
      this.prisma.$queryRaw<{ units: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(i."quantity"), 0)::int AS units
          FROM "shop_order_items" i
          JOIN "shop_orders" o ON o."id" = i."order_id"
          JOIN "shop_products" p ON p."id" = i."product_id"
         WHERE p."kind" = 'SPONSOR' AND o."payment_status" <> 'REFUNDED' ${from ? Prisma.sql`AND o."placed_at" >= ${from}` : Prisma.empty}`);

    const [waitingStats, thisMonth, lastMonth, low, soldOut, sponsorMonth, sponsorAll, needsReview, pendingRefunds] = await Promise.all([
      this.prisma.shopOrder.aggregate({ where: waiting, _count: { _all: true }, _min: { placedAt: true } }),
      net(bounds.this_start, null),
      net(bounds.last_start, bounds.this_start),
      this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT COUNT(*)::int AS n FROM "shop_products"
         WHERE "status" = 'ACTIVE' AND "track_stock" AND "stock_available" > 0 AND "stock_available" <= COALESCE("low_stock_at", ${lowDefault}::int)`),
      this.prisma.shopProduct.count({ where: { status: ShopProductStatus.ACTIVE, trackStock: true, stockAvailable: { lte: 0 } } }),
      sponsored(bounds.this_start),
      sponsored(null),
      this.prisma.shopOrder.count({ where: { reviewReason: { not: null } } }),
      this.prisma.shopRefund.count({ where: { status: ShopRefundStatus.PENDING } }),
    ]);

    const oldest = waitingStats._min.placedAt;
    return {
      toFulfil: {
        count: waitingStats._count._all,
        oldestPlacedAt: oldest,
        oldestAgeDays: oldest ? Math.max(0, Math.floor((Date.now() - oldest.getTime()) / DAY)) : null,
      },
      revenue: { thisMonthCents: thisMonth[0].cents, lastMonthCents: lastMonth[0].cents, currency: 'USD', monthStartsAt: bounds.this_start },
      lowStock: { low: low[0].n, soldOut },
      sponsoredKits: { thisMonth: sponsorMonth[0].units, allTime: sponsorAll[0].units },
      needsReview,
      pendingRefunds,
    };
  }
}