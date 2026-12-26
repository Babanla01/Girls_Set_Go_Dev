/**
 * refunds.service.ts
 * ---------------------------------------------------------------------------
 * Giving money back. MONEY IS WHOLE CENTS.
 *
 *  - An admin asks for a refund of any amount up to what is left (partial refunds are fine). The server works
 *    out what is left itself (paid - already refunded - refunds still waiting) and refuses more.
 *  - The refund row is SAVED FIRST (status PENDING, with a unique key), then the provider is asked, using that key:
 *    asking twice can never refund twice. If the provider cannot be reached, the refund stays PENDING and can be
 *    retried (same key).
 *  - The order's refunded amount and payment status are not set here: the DATABASE derives them from the refunds
 *    that SUCCEEDED, so they cannot drift or exceed what was paid.
 *  - Stock goes back ONLY if the admin chose items to restock for that refund, and only once the refund succeeds
 *    (a RETURN entry in the stock ledger). Nothing returns to stock by default.
 *  - The provider may confirm later (a PENDING refund) or may refund from its own dashboard: its message is matched
 *    to our refund, or recorded as a refund made outside the shop. Doing any of this twice changes nothing.
 */
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, ShopRefundSource, ShopRefundStatus, ShopStockMovementType } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import type { AuthenticatedUser, RequestContext } from '../../../auth/auth.types';
import { AuditService } from '../../../common/audit/audit.service';
import { OutboxService } from '../../../common/outbox/outbox.service';
import type { DbClient } from '../../../common/types/db-client';
import { NotificationsService } from '../../../platform/notifications/notifications.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { typedTextProblem } from '../../forms/form.constants';
import { formatCents } from '../money';
import type { PaymentEvent, RefundResult } from '../payments/payment-provider';
import { PaymentProvider } from '../payments/payment-provider';
import type { RefundDto } from './dto/refund.dto';

type Restock = { orderItemId: string; quantity: number }[];

export interface ProviderEventOutcome {
  status: 'PROCESSED' | 'IGNORED' | 'REVIEW';
  outcome: string;
}

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationsService,
    private readonly payments: PaymentProvider,
  ) {}

  // ------------------------------------------------------------------ request

  async request(admin: AuthenticatedUser, orderId: string, dto: RefundDto, context: RequestContext) {
    const problem = typedTextProblem('The reason', dto.reason, false);
    if (problem) throw new BadRequestException(problem);
    const refundId = randomUUID();

    await this.prisma.$transaction(async (tx) => {
      await this.lockOrder(tx, orderId);
      const order = await tx.shopOrder.findUnique({ where: { id: orderId }, include: { items: true, refunds: { where: { status: ShopRefundStatus.PENDING } } } });
      if (!order) throw new NotFoundException('Order not found.');
      if (!order.providerPaymentId) throw new ConflictException('This order has no payment reference to refund against.');

      const pending = order.refunds.reduce((sum, refund) => sum + refund.amountCents, 0);
      const remaining = order.totalCents - order.refundedCents - pending;
      if (remaining <= 0) throw new ConflictException('There is nothing left to refund on this order.');
      if (dto.amountCents > remaining) throw new BadRequestException(`At most ${formatCents(remaining)} can still be refunded.`);

      const pendingRestock = new Map<string, number>();
      for (const refund of order.refunds) for (const entry of refund.restock as unknown as Restock) pendingRestock.set(entry.orderItemId, (pendingRestock.get(entry.orderItemId) ?? 0) + entry.quantity);
      for (const entry of dto.restock ?? []) {
        const item = order.items.find((candidate) => candidate.id === entry.orderItemId);
        if (!item) throw new BadRequestException('One of the items to return to stock is not part of this order.');
        if (!item.tracked) throw new BadRequestException(`${item.name} is not counted in stock, so it cannot be returned to stock.`);
        const room = item.quantity - item.returnedQuantity - (pendingRestock.get(item.id) ?? 0);
        if (entry.quantity > room) throw new BadRequestException(`Only ${Math.max(0, room)} of ${item.name} can still be returned to stock.`);
      }

      await tx.shopRefund.create({
        data: {
          id: refundId,
          orderId,
          amountCents: dto.amountCents,
          status: ShopRefundStatus.PENDING,
          source: ShopRefundSource.ADMIN,
          reason: dto.reason,
          idempotencyKey: `refund:${refundId}`,
          restock: (dto.restock ?? []) as unknown as Prisma.InputJsonValue,
          actorId: admin.id,
        },
      });
      await tx.shopOrderEvent.create({ data: { orderId, type: 'refund.requested', message: `Refund of ${formatCents(dto.amountCents)} requested.`, actorId: admin.id } });
      await this.audit.record(
        { actorId: admin.id, action: 'shop.refund_requested', entityType: 'shop_order', entityId: orderId, metadata: { refundId, amountCents: dto.amountCents, restockLines: dto.restock?.length ?? 0 }, ipAddress: context.ipAddress },
        tx,
      );
    });

    return this.execute(refundId, admin.id);
  }

  /** Sends a saved, still-pending refund to the provider again (the same key, so it can never refund twice). */
  async retry(admin: AuthenticatedUser, refundId: string, context: RequestContext) {
    const refund = await this.prisma.shopRefund.findUnique({ where: { id: refundId }, select: { status: true, providerRefundId: true, orderId: true } });
    if (!refund) throw new NotFoundException('Refund not found.');
    if (refund.status !== ShopRefundStatus.PENDING) throw new ConflictException('This refund is already finished.');
    if (refund.providerRefundId) throw new ConflictException('This refund was already sent and is waiting for the payment provider to confirm it.');

    await this.audit.record({ actorId: admin.id, action: 'shop.refund_retried', entityType: 'shop_order', entityId: refund.orderId, metadata: { refundId }, ipAddress: context.ipAddress });
    return this.execute(refundId, admin.id);
  }

  private async execute(refundId: string, actorId: string | null) {
    const refund = await this.prisma.shopRefund.findUniqueOrThrow({ where: { id: refundId }, include: { order: { select: { providerPaymentId: true, currency: true } } } });
    if (refund.status === ShopRefundStatus.PENDING) {
      let result: RefundResult;
      try {
        result = await this.payments.refund({
          paymentId: refund.order.providerPaymentId!,
          amountCents: refund.amountCents,
          currency: refund.order.currency,
          idempotencyKey: refund.idempotencyKey,
          ourRefundId: refund.id,
          reason: refund.reason,
        });
      } catch (error) {
        this.logger.error(`Refund ${refund.id} could not be sent to the provider: ${(error as Error).message}`);
        throw new ServiceUnavailableException('The payment provider could not be reached. The refund is saved as pending: please retry it in a moment.');
      }
      await this.finalise(refund.id, result, actorId);
    }

    const fresh = await this.prisma.shopRefund.findUniqueOrThrow({ where: { id: refundId } });
    if (fresh.status === ShopRefundStatus.FAILED) throw new ConflictException(fresh.failureMessage ?? 'The refund could not be made.');
    return { refund: { id: fresh.id, status: fresh.status, amountCents: fresh.amountCents, reason: fresh.reason, restockedAt: fresh.restockedAt } };
  }

  // ------------------------------------------------------------------ outcome

  /** Records what the provider said about a refund. Safe to call twice. */
  private async finalise(refundId: string, result: RefundResult, actorId: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const found = await tx.shopRefund.findUnique({ where: { id: refundId }, select: { orderId: true } });
      if (!found) return;
      await this.lockOrder(tx, found.orderId);
      const refund = await tx.shopRefund.findUniqueOrThrow({ where: { id: refundId } });
      if (refund.status !== ShopRefundStatus.PENDING) return; // a message beat us to it

      const providerRefundId = refund.providerRefundId ?? result.refundId;
      if (result.status === 'PENDING') {
        if (!refund.providerRefundId) await tx.shopRefund.update({ where: { id: refundId }, data: { providerRefundId } });
        return;
      }
      if (result.status === 'FAILED') {
        await tx.shopRefund.update({ where: { id: refundId }, data: { status: ShopRefundStatus.FAILED, failureMessage: (result.failureMessage ?? 'The refund could not be made.').slice(0, 300), providerRefundId } });
        await tx.shopOrderEvent.create({ data: { orderId: refund.orderId, type: 'refund.failed', message: `Refund of ${formatCents(refund.amountCents)} failed.`, actorId } });
        return;
      }
      await this.applySuccess(tx, refund, providerRefundId, actorId);
    });
  }

  private async applySuccess(tx: DbClient, refund: { id: string; orderId: string; amountCents: number; restock: Prisma.JsonValue }, providerRefundId: string, actorId: string | null): Promise<void> {
    const order = await tx.shopOrder.findUniqueOrThrow({ where: { id: refund.orderId }, include: { items: true } });
    // The database now follows this row: the order's refunded amount and payment status update by themselves.
    await tx.shopRefund.update({ where: { id: refund.id }, data: { status: ShopRefundStatus.SUCCEEDED, providerRefundId } });

    let restocked = 0;
    const restock = (refund.restock as unknown as Restock) ?? [];
    for (const entry of restock) {
      const item = order.items.find((candidate) => candidate.id === entry.orderItemId);
      if (!item || !item.tracked) continue;
      const quantity = Math.min(entry.quantity, item.quantity - item.returnedQuantity);
      if (quantity <= 0) continue;
      const product = await tx.shopProduct.findUnique({ where: { id: item.productId }, select: { trackStock: true } });
      if (!product?.trackStock) continue;

      await tx.shopOrderItem.update({ where: { id: item.id }, data: { returnedQuantity: { increment: quantity } } });
      await tx.shopStockMovement.create({
        data: { productId: item.productId, type: ShopStockMovementType.RETURN, delta: quantity, reason: `Refund for order ${order.orderNumber}`, orderId: order.id, actorId },
      });
      restocked += quantity;
    }
    if (restock.length > 0) await tx.shopRefund.update({ where: { id: refund.id }, data: { restockedAt: new Date() } });

    await tx.shopOrderEvent.create({
      data: {
        orderId: order.id,
        type: 'refund.succeeded',
        message: `${formatCents(refund.amountCents)} refunded${restocked > 0 ? `; ${restocked} item(s) returned to stock` : ''}.`,
        actorId,
      },
    });
    await this.outbox.enqueue(
      {
        toEmail: order.customerEmail,
        template: 'order-refund',
        payload: { orderNumber: order.orderNumber, firstName: order.customerFirstName, amountCents: refund.amountCents },
        entityType: 'shop_order',
        entityId: order.id,
      },
      tx,
    );
    await this.audit.record({ actorId, action: 'shop.refund_succeeded', entityType: 'shop_order', entityId: order.id, metadata: { refundId: refund.id, amountCents: refund.amountCents, restocked } }, tx);
  }

  // --------------------------------------------------------- provider messages

  /** A refund message from the provider: finish one of ours, or record one made in the provider's own dashboard. */
  async applyProviderEvent(event: PaymentEvent): Promise<ProviderEventOutcome> {
    let refund = event.ourRefundId ? await this.prisma.shopRefund.findUnique({ where: { id: event.ourRefundId } }).catch(() => null) : null;
    if (!refund && event.refundId) refund = await this.prisma.shopRefund.findUnique({ where: { providerRefundId: event.refundId } });

    if (refund) {
      if (refund.status !== ShopRefundStatus.PENDING) return { status: 'PROCESSED', outcome: 'Refund was already settled.' };
      const result: RefundResult =
        event.type === 'REFUND_SUCCEEDED'
          ? { refundId: event.refundId ?? refund.providerRefundId ?? `unknown-${refund.id}`, status: 'SUCCEEDED' }
          : { refundId: event.refundId ?? refund.providerRefundId ?? `unknown-${refund.id}`, status: 'FAILED', failureMessage: event.failureReason };
      await this.finalise(refund.id, result, null);
      return { status: 'PROCESSED', outcome: event.type === 'REFUND_SUCCEEDED' ? 'Refund confirmed.' : 'Refund failed.' };
    }

    if (event.type !== 'REFUND_SUCCEEDED' || !event.paymentId || !event.refundId || !event.amountCents) {
      return { status: 'IGNORED', outcome: 'Refund message for something we did not ask for.' };
    }
    const order = await this.prisma.shopOrder.findUnique({ where: { providerPaymentId: event.paymentId }, select: { id: true } });
    if (!order) return { status: 'IGNORED', outcome: 'Not a shop payment.' };
    return this.recordExternal(order.id, event);
  }

  /** A refund made in the provider's dashboard: our books must match the money. */
  private async recordExternal(orderId: string, event: PaymentEvent): Promise<ProviderEventOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrder(tx, orderId);
      if (await tx.shopRefund.findUnique({ where: { providerRefundId: event.refundId! } })) return { status: 'PROCESSED', outcome: 'Refund was already recorded.' } as ProviderEventOutcome;

      const order = await tx.shopOrder.findUniqueOrThrow({ where: { id: orderId } });
      if (event.amountCents! > order.totalCents - order.refundedCents) {
        await tx.shopOrder.update({ where: { id: orderId }, data: { reviewReason: 'A refund made in the payment provider is larger than what is left on this order.' } });
        await tx.shopOrderEvent.create({ data: { orderId, type: 'refund.review', message: 'A refund larger than the remaining amount was made outside the shop. Needs review.' } });
        await this.notifications.notifyAdmins('payment.needs_review', { reference: order.orderNumber, reason: 'A refund made in the payment provider does not fit this order.' }, { db: tx });
        return { status: 'REVIEW', outcome: 'External refund larger than the amount left.' };
      }

      await tx.shopRefund.create({
        data: {
          orderId,
          amountCents: event.amountCents!,
          status: ShopRefundStatus.SUCCEEDED,
          source: ShopRefundSource.PROVIDER,
          reason: "Made in the payment provider's dashboard.",
          providerRefundId: event.refundId!,
          idempotencyKey: `provider:${event.refundId}`,
        },
      });
      await tx.shopOrderEvent.create({ data: { orderId, type: 'refund.external', message: `${formatCents(event.amountCents!)} refunded in the payment provider's own dashboard.` } });
      await this.audit.record({ actorId: null, action: 'shop.refund_recorded_external', entityType: 'shop_order', entityId: orderId, metadata: { amountCents: event.amountCents } }, tx);
      return { status: 'PROCESSED', outcome: 'External refund recorded.' } as ProviderEventOutcome;
    });
  }

  private async lockOrder(tx: DbClient, orderId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "shop_orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`);
    if (rows.length === 0) throw new NotFoundException('Order not found.');
  }
}