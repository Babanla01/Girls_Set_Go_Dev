/**
 * orders.service.ts
 * ---------------------------------------------------------------------------
 * Orders: how one is created, and how the admin finds and reads them.
 *
 * AN ORDER IS CREATED ONLY HERE, only from a payment that the PROVIDER itself reports as paid (we asked it
 * directly - the signed message alone is never enough), and only if what it reports matches OUR saved checkout:
 * the same payment page, the same reference, exactly the same amount in the same currency. Anything else is not an
 * order: it is flagged for a person and the held stock is released.
 *
 * Everything happens in ONE database transaction, so it is all-or-nothing:
 *   - the order, its lines and its history are written (the database refuses an order whose lines do not add up);
 *   - the promo code used (if any) is recorded on the order and its use becomes USED;
 *   - the held stock becomes a sale in the stock ledger (or, if the hold had already been released because the
 *     customer paid very late, the units are taken from stock if there are any - if not, the order is still
 *     created, flagged "short on stock", and an admin is told);
 *   - the checkout becomes PAID, the customer's confirmation email is queued, the admins' bell rings.
 * Doing it twice is harmless: one checkout can only ever make one order (the database enforces it).
 */
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, ShopCheckoutStatus, ShopDeliveryMethod, ShopFulfilmentStatus, ShopStockMovementType } from '@prisma/client';

import { AuditService } from '../../../common/audit/audit.service';
import { OutboxService } from '../../../common/outbox/outbox.service';
import { buildPage, toSkipTake } from '../../../common/pagination/pagination';
import { escapeLike } from '../../../common/search/escape-like';
import type { DbClient } from '../../../common/types/db-client';
import { NotificationsService } from '../../../platform/notifications/notifications.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { lockProducts } from '../checkout/checkout-holds';
import { releaseRedemption, useRedemption } from '../promo/promo-redemptions';
import { formatCents } from '../money';
import { CheckoutState, PaymentProvider } from '../payments/payment-provider';
import type { ListCheckoutsQuery, ListOrdersQuery } from './dto/list-orders.query';
import { orderDetailInclude, toCheckoutListItem, toOrderDetail, toOrderListItem } from './order.view';

export interface SettleInput {
  provider: string;
  /** What the PROVIDER says (from asking it directly), never what a message claims. */
  state: CheckoutState;
  source: 'webhook' | 'reconcile';
}

export type SettleOutcome =
  | { kind: 'ORDER_CREATED'; orderId: string; orderNumber: string; shortfalls: number }
  | { kind: 'ALREADY_ORDERED'; orderNumber: string }
  | { kind: 'UNKNOWN' }
  | { kind: 'REVIEW'; reason: string };

const isUniqueViolation = (error: unknown): boolean => {
  const e = error as { code?: string; message?: string };
  return e?.code === 'P2002' || /unique constraint|duplicate key/i.test(e?.message ?? '');
};

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly payments: PaymentProvider,
  ) {}

  // ------------------------------------------------------------------ creation

  async settlePaid(input: SettleInput): Promise<SettleOutcome> {
    try {
      return await this.prisma.$transaction((tx) => this.settleInTransaction(tx, input), { timeout: 20_000 });
    } catch (error) {
      // Two deliveries at the same instant: the loser lands here after the winner committed.
      if (isUniqueViolation(error)) {
        const order = await this.prisma.shopOrder.findFirst({ where: { providerSessionId: input.state.sessionId }, select: { orderNumber: true } });
        if (order) return { kind: 'ALREADY_ORDERED', orderNumber: order.orderNumber };
      }
      throw error;
    }
  }

  private async settleInTransaction(tx: DbClient, input: SettleInput): Promise<SettleOutcome> {
    const { state } = input;
    if (state.status !== 'PAID') return { kind: 'UNKNOWN' }; // never an order from anything but a paid state

    let found = await tx.shopCheckout.findUnique({ where: { providerSessionId: state.sessionId }, select: { id: true } });
    if (!found && state.checkoutReference) found = await tx.shopCheckout.findUnique({ where: { reference: state.checkoutReference }, select: { id: true } });
    if (!found) return { kind: 'UNKNOWN' };

    // Take turns with anything else touching this checkout, then read it fresh.
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "shop_checkouts" WHERE "id" = ${found.id}::uuid FOR UPDATE`);
    const checkout = await tx.shopCheckout.findUniqueOrThrow({ where: { id: found.id }, include: { items: { orderBy: { position: 'asc' } } } });

    const existing = await tx.shopOrder.findUnique({ where: { checkoutId: checkout.id }, select: { orderNumber: true } });
    if (existing) return { kind: 'ALREADY_ORDERED', orderNumber: existing.orderNumber };

    // The provider's word must match OUR record to the cent.
    const problems: string[] = [];
    if (checkout.providerSessionId && checkout.providerSessionId !== state.sessionId) problems.push('payment page does not match');
    if (state.checkoutReference && state.checkoutReference !== checkout.reference) problems.push('reference does not match');
    if (state.amountCents !== checkout.totalCents) problems.push(`amount paid ${state.amountCents} differs from ${checkout.totalCents}`);
    if (state.currency.toUpperCase() !== checkout.currency) problems.push('currency does not match');
    if (problems.length > 0) {
      await this.rejectPayment(tx, checkout.id, checkout.reference, checkout.status);
      this.logger.error(`Payment for ${checkout.reference} rejected: ${problems.join('; ')}`);
      return { kind: 'REVIEW', reason: problems.join('; ') };
    }
    if (!checkout.providerSessionId) await tx.shopCheckout.update({ where: { id: checkout.id }, data: { providerSessionId: state.sessionId } });

    // ---- the order
    const wasOpen = checkout.status === ShopCheckoutStatus.OPEN;
    const order = await tx.shopOrder.create({
      data: {
        checkoutId: checkout.id,
        customerEmail: checkout.customerEmail,
        customerFirstName: checkout.customerFirstName,
        customerLastName: checkout.customerLastName,
        customerPhone: checkout.customerPhone,
        adultConfirmedAt: checkout.adultConfirmedAt,
        marketingOptIn: checkout.marketingOptIn,
        deliveryMethod: checkout.deliveryMethod,
        shipLine1: checkout.shipLine1,
        shipLine2: checkout.shipLine2,
        shipCity: checkout.shipCity,
        shipState: checkout.shipState,
        shipZip: checkout.shipZip,
        shipCountry: checkout.shipCountry,
        subtotalCents: checkout.subtotalCents,
        shippingCents: checkout.shippingCents,
        taxCents: checkout.taxCents,
        discountCents: checkout.discountCents,
        promoCodeId: checkout.promoCodeId,
        promoCode: checkout.promoCode,
        shippingWaivedCents: checkout.shippingWaivedCents,
        totalCents: checkout.totalCents,
        currency: checkout.currency,
        fulfilmentStatus: checkout.deliveryMethod === ShopDeliveryMethod.NONE ? ShopFulfilmentStatus.NOT_REQUIRED : ShopFulfilmentStatus.PENDING,
        paymentProvider: input.provider,
        providerSessionId: state.sessionId,
        providerPaymentId: state.paymentId,
        items: {
          create: checkout.items.map((item) => ({
            productId: item.productId,
            sku: item.sku,
            name: item.name,
            unitPriceCents: item.unitPriceCents,
            quantity: item.quantity,
            lineTotalCents: item.lineTotalCents,
            taxCents: 0,
            tracked: item.held,
          })),
        },
      },
      select: { id: true, orderNumber: true },
    });

    // ---- the promo code: its use is now USED (a payment that arrived after the hold ran out is honoured too)
    if (checkout.promoCodeId) await useRedemption(tx, checkout.id, order.id);

    // ---- the stock
    const shortfalls = await this.sellStock(tx, checkout.items, order, wasOpen);

    const events: { orderId: string; type: string; message: string }[] = [
      { orderId: order.id, type: 'order.paid', message: `Payment of ${formatCents(checkout.totalCents)} confirmed by ${input.provider}.` },
      shortfalls.length === 0
        ? { orderId: order.id, type: 'stock.sold', message: 'Stock reduced for the items in this order.' }
        : { orderId: order.id, type: 'stock.short', message: `Short on stock: ${shortfalls.map((s) => `${s.sku} (${s.short})`).join(', ')}. Needs a decision.` },
    ];
    await tx.shopOrderEvent.createMany({ data: events });
    if (shortfalls.length > 0) {
      await tx.shopOrder.update({ where: { id: order.id }, data: { reviewReason: `Short on stock: ${shortfalls.map((s) => `${s.sku} x${s.short}`).join(', ')}`.slice(0, 300) } });
    }

    await tx.shopCheckout.update({ where: { id: checkout.id }, data: { status: ShopCheckoutStatus.PAID, lastFailure: null } });

    // ---- the people
    const shop = await this.settings.getGroup('shop');
    await this.outbox.enqueue(
      {
        toEmail: checkout.customerEmail,
        template: 'order-confirmation',
        payload: {
          orderNumber: order.orderNumber,
          firstName: checkout.customerFirstName,
          items: checkout.items.map((item) => ({ name: item.name, quantity: item.quantity, lineTotalCents: item.lineTotalCents })),
          subtotalCents: checkout.subtotalCents,
          shippingCents: checkout.shippingCents,
          taxCents: checkout.taxCents,
          discountCents: checkout.discountCents,
          promoCode: checkout.promoCode,
          shippingWaivedCents: checkout.shippingWaivedCents,
          totalCents: checkout.totalCents,
          delivery: checkout.deliveryMethod,
          collectLabel: checkout.deliveryMethod === ShopDeliveryMethod.COLLECT ? (shop['shop.collect_label'] as string) : null,
        },
        entityType: 'shop_order',
        entityId: order.id,
      },
      tx,
    );
    await this.notifications.notifyAdmins('order.new', { orderNumber: order.orderNumber, totalCents: checkout.totalCents }, { db: tx });
    if (shortfalls.length > 0) {
      await this.notifications.notifyAdmins('payment.needs_review', { reference: order.orderNumber, reason: 'Stock ran short for a paid order.' }, { db: tx });
    }
    await this.audit.record(
      { actorId: null, action: 'shop.order_created', entityType: 'shop_order', entityId: order.id, metadata: { orderNumber: order.orderNumber, source: input.source, shortfalls: shortfalls.length } },
      tx,
    );

    return { kind: 'ORDER_CREATED', orderId: order.id, orderNumber: order.orderNumber, shortfalls: shortfalls.length };
  }

  /** The held stock becomes a sale. Returns the lines that could not be fully sold (stock ran out). */
  private async sellStock(tx: DbClient, items: { productId: string; sku: string; quantity: number; held: boolean }[], order: { id: string; orderNumber: string }, wasOpen: boolean) {
    const tracked = items.filter((item) => item.held).sort((a, b) => a.productId.localeCompare(b.productId));
    await lockProducts(tx, tracked.map((item) => item.productId));
    const stock = new Map((await tx.shopProduct.findMany({ where: { id: { in: tracked.map((i) => i.productId) } }, select: { id: true, trackStock: true, stockReserved: true, stockAvailable: true } })).map((p) => [p.id, p]));

    const shortfalls: { sku: string; short: number }[] = [];
    for (const item of tracked) {
      const product = stock.get(item.productId);
      if (!product?.trackStock) continue;

      const holdIntact = wasOpen && product.stockReserved >= item.quantity;
      if (holdIntact) {
        // Her hold becomes the sale: release it first, then record the sale (the database checks both steps).
        await tx.$executeRaw(
          Prisma.sql`UPDATE "shop_products" SET "stock_reserved" = "stock_reserved" - ${item.quantity}, "updated_at" = CURRENT_TIMESTAMP WHERE "id" = ${item.productId}::uuid AND "stock_reserved" >= ${item.quantity}`,
        );
      } else if (product.stockAvailable < item.quantity) {
        // She paid after her hold was released and the units are gone. The order stands; a person decides.
        shortfalls.push({ sku: item.sku, short: item.quantity - Math.max(0, product.stockAvailable) });
        const sellable = Math.max(0, product.stockAvailable);
        if (sellable === 0) continue;
        await tx.shopStockMovement.create({ data: { productId: item.productId, type: ShopStockMovementType.SALE, delta: -sellable, reason: `Order ${order.orderNumber}`, orderId: order.id } });
        continue;
      }
      await tx.shopStockMovement.create({ data: { productId: item.productId, type: ShopStockMovementType.SALE, delta: -item.quantity, reason: `Order ${order.orderNumber}`, orderId: order.id } });
    }
    return shortfalls;
  }

  /** A payment that does not match our checkout: it is NOT an order. Release the stock and tell the admins. */
  private async rejectPayment(tx: DbClient, checkoutId: string, reference: string, status: ShopCheckoutStatus): Promise<void> {
    if (status === ShopCheckoutStatus.OPEN) {
      await tx.shopCheckout.update({ where: { id: checkoutId }, data: { status: ShopCheckoutStatus.FAILED, lastFailure: 'A payment was received that did not match. Needs review.' } });
      await releaseRedemption(tx, checkoutId);
      const items = await tx.shopCheckoutItem.findMany({ where: { checkoutId, held: true }, orderBy: { productId: 'asc' }, select: { productId: true, quantity: true } });
      for (const item of items) {
        await tx.$executeRaw(
          Prisma.sql`UPDATE "shop_products" SET "stock_reserved" = "stock_reserved" - ${item.quantity}, "updated_at" = CURRENT_TIMESTAMP WHERE "id" = ${item.productId}::uuid AND "stock_reserved" >= ${item.quantity}`,
        );
      }
    }
    await this.notifications.notifyAdmins('payment.needs_review', { reference, reason: 'A payment did not match its checkout.' }, { db: tx });
  }

  // --------------------------------------------------------------------- admin

  async list(query: ListOrdersQuery) {
    const q = query.q;
    const where: Prisma.ShopOrderWhereInput = {
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(query.fulfilmentStatus ? { fulfilmentStatus: query.fulfilmentStatus } : {}),
      ...(query.delivery ? { deliveryMethod: query.delivery } : {}),
      ...(query.needsReview ? { reviewReason: { not: null } } : {}),
      ...(q
        ? {
            OR: [
              { orderNumber: { contains: escapeLike(q.toUpperCase()) } },
              { customerEmail: { contains: escapeLike(q.toLowerCase()) } },
              { customerLastName: { contains: escapeLike(q), mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.shopOrder.count({ where }),
      this.prisma.shopOrder.findMany({ where, orderBy: [{ placedAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query), include: { _count: { select: { items: true } } } }),
    ]);
    return buildPage(rows.map(toOrderListItem), total, query);
  }

  async getOne(id: string) {
    const order = await this.prisma.shopOrder.findUnique({ where: { id }, include: orderDetailInclude });
    if (!order) throw new NotFoundException('Order not found.');
    return { order: toOrderDetail(order, order.providerPaymentId ? this.payments.dashboardUrl(order.providerPaymentId) : null) };
  }

  /** Checkouts that did not become orders (and ones still waiting), so support can see "No order" with the reason. */
  async listCheckouts(query: ListCheckoutsQuery) {
    const where: Prisma.ShopCheckoutWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.q ? { OR: [{ reference: { contains: escapeLike(query.q.toUpperCase()) } }, { customerEmail: { contains: escapeLike(query.q.toLowerCase()) } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.shopCheckout.count({ where }),
      this.prisma.shopCheckout.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query), include: { order: { select: { orderNumber: true } }, _count: { select: { items: true } } } }),
    ]);
    return buildPage(rows.map(toCheckoutListItem), total, query);
  }

  /** Used by the refund service. */
  async requireOrder(id: string) {
    const order = await this.prisma.shopOrder.findUnique({ where: { id }, select: { id: true } });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  conflict(message: string): ConflictException {
    return new ConflictException(message);
  }
}