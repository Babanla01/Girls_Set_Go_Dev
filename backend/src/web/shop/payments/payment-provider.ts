/**
 * payment-provider.ts
 * ---------------------------------------------------------------------------
 * THE PAYMENT PROVIDER "PLUG": everything the shop needs from a payment service, in provider-neutral words.
 *
 * The shop (cart, checkout, orders, stock, refunds) only ever talks to this interface. It never mentions Stripe,
 * Paystack or anything else, so a provider can be added or swapped by writing ONE new class that fills this in:
 *
 *   createCheckout    start a payment page and get the address to send the customer to
 *   retrieveCheckout  ask the provider directly "is this really paid, and for how much?" (our independent check)
 *   expireCheckout    close an unfinished payment page
 *   refund            give money back
 *   parseWebhook      check a message from the provider is genuine (its signature, on the ORIGINAL bytes) and
 *                     turn it into a neutral PaymentEvent
 *
 * Rules every provider must follow:
 *   - money is WHOLE MINOR UNITS (cents) as integers; currency is an upper-case code such as "USD";
 *   - parseWebhook either returns an event whose signature was verified, or throws InvalidWebhookError;
 *   - nothing here decides whether an order is paid: the provider only REPORTS, the shop decides.
 *
 * To add a provider (for example Paystack): write a class extending PaymentProvider (its webhook header and
 * signature scheme go inside parseWebhook), add its name to PAYMENT_PROVIDER in env.validation.ts, and add one
 * line to payment-provider.factory.ts. Nothing else changes.
 */
export type PaymentEventType =
  | 'CHECKOUT_PAID' //            the customer paid (to be double-checked with retrieveCheckout)
  | 'CHECKOUT_EXPIRED' //         the payment page timed out unpaid
  | 'CHECKOUT_FAILED' //          the payment ended in failure for good
  | 'PAYMENT_ATTEMPT_FAILED' //   one card attempt failed (the customer may try again on the same page)
  | 'REFUND_SUCCEEDED'
  | 'REFUND_FAILED'
  | 'IGNORED'; //                something we do not use

/** A verified message from the provider, in neutral form. */
export interface PaymentEvent {
  provider: string;
  /** The provider's id of this message; the same message delivered twice has the same id. */
  eventId: string;
  type: PaymentEventType;
  /** false = the message is about something that is not a shop payment (for example a donation on the same account). */
  isOurs: boolean;
  /** The provider's id of the payment page. */
  sessionId?: string;
  /** Our reference for the checkout (CHK-...), carried by the provider as metadata. */
  checkoutReference?: string;
  /** The provider's id of the payment itself (what refunds are made against). */
  paymentId?: string;
  amountCents?: number;
  currency?: string;
  failureReason?: string;
  /** For refund messages: the provider's refund id, and our own refund id if we sent one. */
  refundId?: string;
  ourRefundId?: string;
}

export interface CheckoutLineInput {
  name: string;
  unitAmountCents: number;
  quantity: number;
}

export interface CreateCheckoutInput {
  checkoutId: string;
  reference: string;
  customerEmail: string;
  lines: CheckoutLineInput[];
  shippingCents: number;
  taxCents: number;
  discountCents: number;
  /** The promo code's text, to name the discount on the payment page. */
  discountLabel?: string;
  totalCents: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
  /** Sending the same key twice creates only one payment page. */
  idempotencyKey: string;
}

export interface CreatedCheckout {
  sessionId: string;
  redirectUrl: string;
}

/** What the provider itself says about a payment page, right now. */
export interface CheckoutState {
  sessionId: string;
  status: 'OPEN' | 'PAID' | 'EXPIRED';
  amountCents: number;
  currency: string;
  paymentId: string | null;
  checkoutReference: string | null;
}

export interface RefundRequest {
  paymentId: string;
  amountCents: number;
  currency: string;
  /** Sending the same key twice makes only one refund. */
  idempotencyKey: string;
  ourRefundId: string;
  reason?: string;
}

export interface RefundResult {
  refundId: string;
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED';
  failureMessage?: string;
}

export type ExpireResult = 'EXPIRED' | 'ALREADY_EXPIRED' | 'ALREADY_PAID';

export type WebhookHeaders = Record<string, string | string[] | undefined>;

/** The message did not come from the provider, was altered, or is too old. */
export class InvalidWebhookError extends Error {}

/** The provider could not be reached or refused a request (network problem, bad key ...). */
export class PaymentProviderError extends Error {}

/** The provider has no such payment page: it is not something we created (retrying would never help). */
export class PaymentNotFoundError extends PaymentProviderError {}

/** The abstract class doubles as the injection token: `constructor(private readonly payments: PaymentProvider)`. */
export abstract class PaymentProvider {
  abstract readonly name: string;
  abstract createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout>;
  abstract retrieveCheckout(sessionId: string): Promise<CheckoutState>;
  abstract expireCheckout(sessionId: string): Promise<ExpireResult>;
  abstract refund(request: RefundRequest): Promise<RefundResult>;
  /** Verifies the signature against the ORIGINAL request bytes. Throws InvalidWebhookError if it is not genuine. */
  abstract parseWebhook(rawBody: Buffer, headers: WebhookHeaders): PaymentEvent;

  /** A link to this payment in the provider's own dashboard (for the admin's order page), or null if there is none. */
  dashboardUrl(_paymentId: string): string | null {
    return null;
  }
}

/** The first value of a header, whatever its capitalisation. */
export function headerValue(headers: WebhookHeaders, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/** Defence in depth: refuse to send a provider a payment whose lines do not add up to the total. */
export function assertTotalsAddUp(input: CreateCheckoutInput): void {
  const lines = input.lines.reduce((sum, line) => sum + line.unitAmountCents * line.quantity, 0);
  if (lines + input.shippingCents + input.taxCents - input.discountCents !== input.totalCents) {
    throw new PaymentProviderError('The payment lines do not add up to the total.');
  }
  if (!Number.isInteger(input.totalCents) || input.totalCents < 50) throw new PaymentProviderError('The payment total is not valid.');
}