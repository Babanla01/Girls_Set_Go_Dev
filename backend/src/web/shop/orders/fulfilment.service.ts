/**
 * fulfilment.service.ts
 * ---------------------------------------------------------------------------
 * Packing and shipping, after an order is paid. (The order's PAYMENT never changes here: that follows the provider.)
 *
 *   SHIP         posted orders: carrier + tracking number, optionally emailed to the customer. PENDING -> SHIPPED, or
 *                RETURNED -> SHIPPED (sent again, as a new shipment).
 *   COLLECTED    orders to collect at an event: PENDING -> COLLECTED.
 *   RETURNED     SHIPPED / COLLECTED -> RETURNED (a refund is a separate, deliberate step).
 *   CORRECT      fix a typing mistake in a shipment's carrier / tracking number / note, and optionally email it again.
 *   NOTE         an internal staff note on the order (never shown to the customer).
 *   PACKING SLIP what goes in the box: items (no prices), what each kit contains, where it goes.
 *
 * Safe by construction: every change locks the order first (two admins cannot both ship it), the allowed moves are
 * ALSO enforced by the database, a fully refunded order cannot be shipped, and the order history records each step
 * without free text (history never holds personal details).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ShopDeliveryMethod, ShopFulfilmentStatus, ShopPaymentStatus } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../../auth/auth.types';
import { AuditService } from '../../../common/audit/audit.service';
import { OutboxService } from '../../../common/outbox/outbox.service';
import type { DbClient } from '../../../common/types/db-client';
import { SettingsService } from '../../../platform/settings/settings.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { typedTextProblem } from '../../forms/form.constants';
import { normaliseCarrier, trackingUrl } from './carriers';
import type { OrderNoteDto, ShipOrderDto, UpdateShipmentDto } from './dto/fulfilment.dto';

const ENTITY = 'shop_order';

@Injectable()
export class FulfilmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
  ) {}

  // --------------------------------------------------------------------- ship

  async ship(admin: AuthenticatedUser, orderId: string, dto: ShipOrderDto, context: RequestContext) {
    const carrier = normaliseCarrier(dto.carrier);
    this.checkText('The carrier', carrier);
    if (dto.note) this.checkText('The note', dto.note);

    const shipment = await this.prisma.$transaction(async (tx) => {
      const order = await this.lockedOrder(tx, orderId);
      if (order.deliveryMethod !== ShopDeliveryMethod.SHIP) {
        throw new ConflictException(order.deliveryMethod === ShopDeliveryMethod.COLLECT ? 'This order is collected at an event: mark it "collected" instead.' : 'This order has nothing to post.');
      }
      if (order.paymentStatus === ShopPaymentStatus.REFUNDED) throw new ConflictException('This order has been fully refunded, so it should not be shipped.');
      if (order.fulfilmentStatus !== ShopFulfilmentStatus.PENDING && order.fulfilmentStatus !== ShopFulfilmentStatus.RETURNED) {
        throw new ConflictException('This order has already been shipped. To fix a typing mistake, correct the shipment instead.');
      }

      const created = await tx.shopShipment.create({
        data: { orderId, carrier, trackingNumber: dto.trackingNumber, note: dto.note ?? '', actorId: admin.id, ...(dto.emailCustomer !== false ? { emailedAt: new Date() } : {}) },
      });
      await tx.shopOrder.update({ where: { id: orderId }, data: { fulfilmentStatus: ShopFulfilmentStatus.SHIPPED } });
      await tx.shopOrderEvent.create({ data: { orderId, type: 'order.shipped', message: `Shipped with ${carrier}, tracking ${dto.trackingNumber}.`, actorId: admin.id } });
      if (dto.emailCustomer !== false) await this.queueShippedEmail(tx, order, carrier, dto.trackingNumber);
      await this.audit.record(
        { actorId: admin.id, action: 'shop.order_shipped', entityType: ENTITY, entityId: orderId, metadata: { shipmentId: created.id, carrier, emailed: dto.emailCustomer !== false }, ipAddress: context.ipAddress },
        tx,
      );
      return created;
    });
    return { shipment: this.shipmentView(shipment) };
  }

  // ---------------------------------------------------------------- collected

  async markCollected(admin: AuthenticatedUser, orderId: string, context: RequestContext) {
    await this.prisma.$transaction(async (tx) => {
      const order = await this.lockedOrder(tx, orderId);
      if (order.deliveryMethod !== ShopDeliveryMethod.COLLECT) throw new ConflictException('Only an order that is collected at an event can be marked as collected.');
      if (order.fulfilmentStatus !== ShopFulfilmentStatus.PENDING) throw new ConflictException('This order has already been handed over.');

      await tx.shopOrder.update({ where: { id: orderId }, data: { fulfilmentStatus: ShopFulfilmentStatus.COLLECTED } });
      await tx.shopOrderEvent.create({ data: { orderId, type: 'order.collected', message: 'Handed over at an event.', actorId: admin.id } });
      await this.audit.record({ actorId: admin.id, action: 'shop.order_collected', entityType: ENTITY, entityId: orderId, ipAddress: context.ipAddress }, tx);
    });
    return { ok: true as const, fulfilmentStatus: ShopFulfilmentStatus.COLLECTED };
  }

  // ----------------------------------------------------------------- returned

  async markReturned(admin: AuthenticatedUser, orderId: string, context: RequestContext) {
    await this.prisma.$transaction(async (tx) => {
      const order = await this.lockedOrder(tx, orderId);
      if (order.fulfilmentStatus !== ShopFulfilmentStatus.SHIPPED && order.fulfilmentStatus !== ShopFulfilmentStatus.COLLECTED) {
        throw new ConflictException('Only an order that was shipped or collected can be marked as returned.');
      }
      await tx.shopOrder.update({ where: { id: orderId }, data: { fulfilmentStatus: ShopFulfilmentStatus.RETURNED } });
      await tx.shopOrderEvent.create({ data: { orderId, type: 'order.returned', message: 'The order came back. Refund it, or send it again.', actorId: admin.id } });
      await this.audit.record({ actorId: admin.id, action: 'shop.order_returned', entityType: ENTITY, entityId: orderId, ipAddress: context.ipAddress }, tx);
    });
    return { ok: true as const, fulfilmentStatus: ShopFulfilmentStatus.RETURNED };
  }

  // ------------------------------------------------------------------ correct

  async correctShipment(admin: AuthenticatedUser, shipmentId: string, dto: UpdateShipmentDto, context: RequestContext) {
    if (dto.carrier === undefined && dto.trackingNumber === undefined && dto.note === undefined && !dto.resendEmail) throw new BadRequestException('Nothing to update.');
    if (dto.carrier) this.checkText('The carrier', dto.carrier);
    if (dto.note) this.checkText('The note', dto.note);

    const found = await this.prisma.shopShipment.findUnique({ where: { id: shipmentId }, select: { orderId: true } });
    if (!found) throw new NotFoundException('Shipment not found.');

    const shipment = await this.prisma.$transaction(async (tx) => {
      const order = await this.lockedOrder(tx, found.orderId);
      const latest = await tx.shopShipment.findFirst({ where: { orderId: order.id }, orderBy: { shippedAt: 'desc' }, select: { id: true } });
      if (latest?.id !== shipmentId) throw new ConflictException('Only the latest shipment of an order can be corrected.');
      if (order.fulfilmentStatus !== ShopFulfilmentStatus.SHIPPED) throw new ConflictException('This order is no longer marked as shipped.');

      const current = await tx.shopShipment.findUniqueOrThrow({ where: { id: shipmentId } });
      const carrier = dto.carrier ? normaliseCarrier(dto.carrier) : current.carrier;
      const trackingNumber = dto.trackingNumber ?? current.trackingNumber;
      const changed = carrier !== current.carrier || trackingNumber !== current.trackingNumber || (dto.note !== undefined && dto.note !== current.note);
      if (!changed && !dto.resendEmail) return current;

      const updated = await tx.shopShipment.update({
        where: { id: shipmentId },
        data: { carrier, trackingNumber, ...(dto.note !== undefined ? { note: dto.note } : {}), ...(dto.resendEmail ? { emailedAt: new Date() } : {}) },
      });
      if (changed) await tx.shopOrderEvent.create({ data: { orderId: order.id, type: 'shipment.corrected', message: `Shipment details corrected: ${carrier}, tracking ${trackingNumber}.`, actorId: admin.id } });
      if (dto.resendEmail) await this.queueShippedEmail(tx, order, carrier, trackingNumber);
      await this.audit.record(
        { actorId: admin.id, action: 'shop.shipment_corrected', entityType: ENTITY, entityId: order.id, metadata: { shipmentId, resent: dto.resendEmail === true }, ipAddress: context.ipAddress },
        tx,
      );
      return updated;
    });
    return { shipment: this.shipmentView(shipment) };
  }

  // --------------------------------------------------------------------- note

  async updateNote(admin: AuthenticatedUser, orderId: string, dto: OrderNoteDto, context: RequestContext) {
    const problem = dto.note ? typedTextProblem('The note', dto.note, true) : null;
    if (problem) throw new BadRequestException(problem);

    await this.prisma.$transaction(async (tx) => {
      await this.lockedOrder(tx, orderId);
      await tx.shopOrder.update({ where: { id: orderId }, data: { staffNote: dto.note } });
      // The history says that the note changed, never what it says (a note may contain personal details).
      await tx.shopOrderEvent.create({ data: { orderId, type: 'note.updated', message: dto.note ? 'Staff note updated.' : 'Staff note cleared.', actorId: admin.id } });
      await this.audit.record({ actorId: admin.id, action: 'shop.order_note_updated', entityType: ENTITY, entityId: orderId, ipAddress: context.ipAddress }, tx);
    });
    return { ok: true as const, note: dto.note };
  }

  // ------------------------------------------------------------- packing slip

  /** What the packer needs: no prices, what each kit contains, where it goes. */
  async packingSlip(admin: AuthenticatedUser, orderId: string, context: RequestContext) {
    const order = await this.prisma.shopOrder.findUnique({ where: { id: orderId }, include: { items: { orderBy: { sku: 'asc' } } } });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.deliveryMethod === ShopDeliveryMethod.NONE) throw new ConflictException('This order has nothing to pack.');

    const [products, shop] = await Promise.all([
      this.prisma.shopProduct.findMany({ where: { id: { in: order.items.map((item) => item.productId) } }, select: { id: true, boxContents: true, smallPartsWarning: true, kind: true } }),
      this.settings.getGroup('shop'),
    ]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const lines = order.items.filter((item) => byId.get(item.productId)?.kind !== 'SPONSOR');

    await this.audit.record({ actorId: admin.id, action: 'shop.packing_slip_viewed', entityType: ENTITY, entityId: orderId, ipAddress: context.ipAddress });
    return {
      packingSlip: {
        orderNumber: order.orderNumber,
        placedAt: order.placedAt,
        delivery: order.deliveryMethod,
        deliveryLabel: order.deliveryMethod === ShopDeliveryMethod.COLLECT ? (shop['shop.collect_label'] as string) : 'Post',
        recipient: { name: `${order.customerFirstName} ${order.customerLastName}`, phone: order.customerPhone },
        shipTo: order.shipLine1 ? { line1: order.shipLine1, line2: order.shipLine2, city: order.shipCity, state: order.shipState, zip: order.shipZip, country: order.shipCountry } : null,
        items: lines.map((item) => ({ sku: item.sku, name: item.name, quantity: item.quantity, contains: byId.get(item.productId)?.boxContents ?? [] })),
        smallPartsWarning: lines.some((item) => byId.get(item.productId)?.smallPartsWarning) ? (shop['shop.small_parts_text'] as string) : null,
        staffNote: order.staffNote || null,
        status: order.fulfilmentStatus,
      },
    };
  }

  // ------------------------------------------------------------------ helpers

  private checkText(label: string, value: string): void {
    const problem = typedTextProblem(label, value, false);
    if (problem) throw new BadRequestException(problem);
  }

  /** Takes turns with anyone else changing this order; 404 if it does not exist. */
  private async lockedOrder(tx: DbClient, orderId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "shop_orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`);
    if (rows.length === 0) throw new NotFoundException('Order not found.');
    return tx.shopOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: { id: true, orderNumber: true, customerEmail: true, customerFirstName: true, deliveryMethod: true, fulfilmentStatus: true, paymentStatus: true },
    });
  }

  private async queueShippedEmail(tx: DbClient, order: { id: string; orderNumber: string; customerEmail: string; customerFirstName: string }, carrier: string, trackingNumber: string): Promise<void> {
    await this.outbox.enqueue(
      {
        toEmail: order.customerEmail,
        template: 'order-shipped',
        payload: { orderNumber: order.orderNumber, firstName: order.customerFirstName, carrier, trackingNumber, trackingUrl: trackingUrl(carrier, trackingNumber) },
        entityType: 'shop_order',
        entityId: order.id,
      },
      tx,
    );
  }

  private shipmentView(row: { id: string; carrier: string; trackingNumber: string; note: string; shippedAt: Date; emailedAt: Date | null }) {
    return { id: row.id, carrier: row.carrier, trackingNumber: row.trackingNumber, trackingUrl: trackingUrl(row.carrier, row.trackingNumber), note: row.note, shippedAt: row.shippedAt, emailedAt: row.emailedAt };
  }
}