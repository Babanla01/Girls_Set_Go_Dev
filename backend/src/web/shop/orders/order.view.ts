/**
 * order.view.ts - what an order looks like for the admin. Money is whole cents.
 * Personal data (customer, address): only admins ever see it. Never written to a log.
 */
import type { Prisma } from '@prisma/client';

export const orderDetailInclude = {
  items: { orderBy: { sku: 'asc' as const } },
  events: { orderBy: { createdAt: 'asc' as const }, include: { actor: { select: { id: true, fullName: true } } } },
  refunds: { orderBy: { createdAt: 'asc' as const }, include: { actor: { select: { id: true, fullName: true } } } },
  checkout: { select: { reference: true } },
} satisfies Prisma.ShopOrderInclude;

type DetailRow = Prisma.ShopOrderGetPayload<{ include: typeof orderDetailInclude }>;
type ListRow = Prisma.ShopOrderGetPayload<{ include: { _count: { select: { items: true } } } }>;
type CheckoutRow = Prisma.ShopCheckoutGetPayload<{ include: { order: { select: { orderNumber: true } }; _count: { select: { items: true } } } }>;

const address = (row: { shipLine1: string | null; shipLine2: string | null; shipCity: string | null; shipState: string | null; shipZip: string | null; shipCountry: string }) =>
  row.shipLine1 ? { line1: row.shipLine1, line2: row.shipLine2, city: row.shipCity, state: row.shipState, zip: row.shipZip, country: row.shipCountry } : null;

export const toOrderListItem = (row: ListRow) => ({
  id: row.id,
  orderNumber: row.orderNumber,
  placedAt: row.placedAt,
  customer: { name: `${row.customerFirstName} ${row.customerLastName}`, email: row.customerEmail },
  deliveryMethod: row.deliveryMethod,
  itemCount: row._count.items,
  totals: { totalCents: row.totalCents, refundedCents: row.refundedCents, currency: row.currency },
  paymentStatus: row.paymentStatus,
  fulfilmentStatus: row.fulfilmentStatus,
  needsReview: row.reviewReason !== null,
});

export function toOrderDetail(row: DetailRow) {
  const pending = row.refunds.filter((refund) => refund.status === 'PENDING').reduce((sum, refund) => sum + refund.amountCents, 0);
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    checkoutReference: row.checkout.reference,
    placedAt: row.placedAt,
    customer: { firstName: row.customerFirstName, lastName: row.customerLastName, email: row.customerEmail, phone: row.customerPhone, adultConfirmedAt: row.adultConfirmedAt, marketingOptIn: row.marketingOptIn },
    deliveryMethod: row.deliveryMethod,
    shipTo: address(row),
    items: row.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      sku: item.sku,
      name: item.name,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      lineTotalCents: item.lineTotalCents,
      taxCents: item.taxCents,
      tracked: item.tracked,
      returnedQuantity: item.returnedQuantity,
    })),
    totals: {
      subtotalCents: row.subtotalCents,
      shippingCents: row.shippingCents,
      taxCents: row.taxCents,
      discountCents: row.discountCents,
      totalCents: row.totalCents,
      refundedCents: row.refundedCents,
      refundableCents: Math.max(0, row.totalCents - row.refundedCents - pending),
      currency: row.currency,
    },
    paymentStatus: row.paymentStatus,
    fulfilmentStatus: row.fulfilmentStatus,
    payment: { provider: row.paymentProvider, reference: row.providerPaymentId },
    staffNote: row.staffNote,
    reviewReason: row.reviewReason,
    refunds: row.refunds.map((refund) => ({
      id: refund.id,
      amountCents: refund.amountCents,
      status: refund.status,
      source: refund.source,
      reason: refund.reason,
      restock: refund.restock,
      restockedAt: refund.restockedAt,
      failureMessage: refund.failureMessage,
      by: refund.actor ? { id: refund.actor.id, name: refund.actor.fullName } : null,
      createdAt: refund.createdAt,
    })),
    timeline: row.events.map((event) => ({ type: event.type, message: event.message, by: event.actor ? { id: event.actor.id, name: event.actor.fullName } : null, at: event.createdAt })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const toCheckoutListItem = (row: CheckoutRow) => ({
  id: row.id,
  reference: row.reference,
  status: row.status,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  customer: { name: `${row.customerFirstName} ${row.customerLastName}`, email: row.customerEmail },
  deliveryMethod: row.deliveryMethod,
  itemCount: row._count.items,
  totalCents: row.totalCents,
  currency: row.currency,
  provider: row.provider,
  failure: row.lastFailure,
  orderNumber: row.order?.orderNumber ?? null,
});