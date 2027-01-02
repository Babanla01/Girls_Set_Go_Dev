/**
 * stripe-payment.provider.ts
 * ---------------------------------------------------------------------------
 * Stripe, behind the provider-neutral interface (see payment-provider.ts). Uses Stripe's official library.
 *
 *  - The customer pays on STRIPE'S OWN page (Checkout): card numbers never touch this server.
 *  - Money is whole cents. The amounts we send are computed by the shop on the server; Stripe is only told
 *    to charge them. Tax is 0 for now (no Stripe Tax); the lines always add up to the total or we refuse to send.
 *    A promo-code discount is sent as ONE one-time coupon for exactly that amount (used once), so Stripe's page
 *    shows "Promo CODE" and charges the discounted total.
 *  - Webhooks: the signature is checked with Stripe's library against the ORIGINAL request bytes and the
 *    signing secret from the environment; a message older than 5 minutes is refused (replay protection).
 *  - Every message is tagged: sessions, payment intents and refunds we create carry metadata app=gsg-shop, so
 *    messages about other things on the same Stripe account (donations) are recognised and ignored.
 *  - Creating a page and refunding use idempotency keys, so a retry never charges or refunds twice.
 *  - Test mode: only a "sk_test_" key is accepted unless PAYMENTS_GO_LIVE=true (also checked in env.validation.ts).
 */
import { Logger } from '@nestjs/common';
import Stripe from 'stripe';

import {
  CheckoutState,
  CreateCheckoutInput,
  CreatedCheckout,
  ExpireResult,
  InvalidWebhookError,
  PaymentEvent,
  PaymentNotFoundError,
  PaymentProvider,
  PaymentProviderError,
  RefundRequest,
  RefundResult,
  WebhookHeaders,
  assertTotalsAddUp,
  headerValue,
} from './payment-provider';

export const STRIPE_APP_TAG = 'gsg-shop';

export interface StripeProviderOptions {
  secretKey: string;
  webhookSecret: string;
  /** Lets tests supply a stand-in for Stripe's library. */
  client?: Stripe;
}

const cut = (value: string | null | undefined, max: number): string | undefined => (value ? value.slice(0, max) : undefined);

export class StripePaymentProvider extends PaymentProvider {
  readonly name = 'stripe';
  private readonly logger = new Logger('StripePaymentProvider');
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;
  private readonly testMode: boolean;

  constructor(options: StripeProviderOptions) {
    super();
    this.webhookSecret = options.webhookSecret;
    this.testMode = /_test_/.test(options.secretKey);
    this.stripe = options.client ?? new Stripe(options.secretKey, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'girls-set-go-shop' } });
  }

  /** The payment in Stripe's dashboard (the test-mode dashboard while a test key is used). */
  override dashboardUrl(paymentId: string): string | null {
    return /^pi_[A-Za-z0-9]+$/.test(paymentId) ? `https://dashboard.stripe.com/${this.testMode ? 'test/' : ''}payments/${paymentId}` : null;
  }

  // -------------------------------------------------------------------- pages

  async createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout> {
    assertTotalsAddUp(input);
    const currency = input.currency.toLowerCase();
    const metadata = { app: STRIPE_APP_TAG, checkout_reference: input.reference, checkout_id: input.checkoutId };

    try {
      // A discount is shown on Stripe's page as a one-time coupon for exactly this amount, used once.
      const coupon =
        input.discountCents > 0
          ? await this.stripe.coupons.create(
              { amount_off: input.discountCents, currency, duration: 'once', max_redemptions: 1, name: (input.discountLabel ? `Promo ${input.discountLabel}` : 'Discount').slice(0, 40), metadata },
              { idempotencyKey: `${input.idempotencyKey}:coupon` },
            )
          : null;
      const session = await this.stripe.checkout.sessions.create(
        {
          mode: 'payment',
          client_reference_id: input.reference,
          customer_email: input.customerEmail,
          line_items: [
            ...input.lines.map((line) => ({
              quantity: line.quantity,
              price_data: { currency, unit_amount: line.unitAmountCents, product_data: { name: line.name.slice(0, 250) } },
            })),
            ...(input.shippingCents > 0
              ? [{ quantity: 1, price_data: { currency, unit_amount: input.shippingCents, product_data: { name: 'Shipping' } } }]
              : []),
          ],
          ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
          metadata,
          payment_intent_data: { metadata },
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_at: Math.floor(input.expiresAt.getTime() / 1000),
        },
        { idempotencyKey: input.idempotencyKey },
      );
      if (!session.url) throw new PaymentProviderError('The provider returned no payment page.');
      return { sessionId: session.id, redirectUrl: session.url };
    } catch (error) {
      throw this.wrap(error, 'createCheckout');
    }
  }

  async retrieveCheckout(sessionId: string): Promise<CheckoutState> {
    try {
      const session = await this.stripe.checkout.sessions.retrieve(sessionId);
      return this.stateOf(session);
    } catch (error) {
      throw this.wrap(error, 'retrieveCheckout');
    }
  }

  async expireCheckout(sessionId: string): Promise<ExpireResult> {
    try {
      await this.stripe.checkout.sessions.expire(sessionId);
      return 'EXPIRED';
    } catch (error) {
      // It may already be over: ask Stripe what really happened before deciding.
      try {
        const state = this.stateOf(await this.stripe.checkout.sessions.retrieve(sessionId));
        if (state.status === 'PAID') return 'ALREADY_PAID';
        if (state.status === 'EXPIRED') return 'ALREADY_EXPIRED';
      } catch {
        /* fall through to the original error */
      }
      throw this.wrap(error, 'expireCheckout');
    }
  }

  // ------------------------------------------------------------------ refunds

  async refund(request: RefundRequest): Promise<RefundResult> {
    try {
      const refund = await this.stripe.refunds.create(
        {
          payment_intent: request.paymentId,
          amount: request.amountCents,
          reason: 'requested_by_customer',
          metadata: { app: STRIPE_APP_TAG, refund_id: request.ourRefundId },
        },
        { idempotencyKey: request.idempotencyKey },
      );
      return this.refundResult(refund);
    } catch (error) {
      throw this.wrap(error, 'refund');
    }
  }

  // ----------------------------------------------------------------- webhooks

  parseWebhook(rawBody: Buffer, headers: WebhookHeaders): PaymentEvent {
    const signature = headerValue(headers, 'stripe-signature');
    if (!signature) throw new InvalidWebhookError('Missing signature.');

    let event: Stripe.Event;
    try {
      // The library checks the signature (HMAC over the ORIGINAL bytes) and rejects messages older than 5 minutes.
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch {
      throw new InvalidWebhookError('Signature check failed.');
    }
    return this.normalise(event);
  }

  /** Stripe's message, in neutral words. Only what the shop needs; nothing about the customer. */
  private normalise(event: Stripe.Event): PaymentEvent {
    const base = { provider: this.name, eventId: event.id, isOurs: false };
    const object = event.data.object as unknown as Record<string, unknown>;
    const metadata = (object.metadata ?? {}) as Record<string, string>;
    const ours = metadata.app === STRIPE_APP_TAG;

    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = object as unknown as Stripe.Checkout.Session;
        // "completed" with payment still "unpaid" is a delayed payment method: wait for async_payment_succeeded.
        if (session.payment_status !== 'paid') return { ...base, type: 'IGNORED', isOurs: ours };
        return { ...base, type: 'CHECKOUT_PAID', isOurs: ours, ...this.sessionFacts(session) };
      }
      case 'checkout.session.expired':
        return { ...base, type: 'CHECKOUT_EXPIRED', isOurs: ours, ...this.sessionFacts(object as unknown as Stripe.Checkout.Session) };
      case 'checkout.session.async_payment_failed':
        return { ...base, type: 'CHECKOUT_FAILED', isOurs: ours, ...this.sessionFacts(object as unknown as Stripe.Checkout.Session), failureReason: 'The payment did not go through.' };
      case 'payment_intent.payment_failed': {
        const intent = object as unknown as Stripe.PaymentIntent;
        return {
          ...base,
          type: 'PAYMENT_ATTEMPT_FAILED',
          isOurs: ours,
          checkoutReference: metadata.checkout_reference,
          paymentId: intent.id,
          failureReason: cut(intent.last_payment_error?.message, 200) ?? 'The card attempt failed.',
        };
      }
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed': {
        const refund = object as unknown as Stripe.Refund;
        const type = refund.status === 'succeeded' ? 'REFUND_SUCCEEDED' : refund.status === 'failed' || refund.status === 'canceled' ? 'REFUND_FAILED' : 'IGNORED';
        // A refund may come from Stripe's own dashboard (no tag): the shop decides by looking up the payment.
        return {
          ...base,
          type,
          isOurs: true,
          refundId: refund.id,
          ourRefundId: metadata.refund_id,
          paymentId: typeof refund.payment_intent === 'string' ? refund.payment_intent : (refund.payment_intent?.id ?? undefined),
          amountCents: refund.amount,
          currency: refund.currency?.toUpperCase(),
          failureReason: cut(refund.failure_reason ?? undefined, 200),
        };
      }
      default:
        return { ...base, type: 'IGNORED', isOurs: ours };
    }
  }

  // ----------------------------------------------------------------- helpers

  private sessionFacts(session: Stripe.Checkout.Session) {
    return {
      sessionId: session.id,
      checkoutReference: session.client_reference_id ?? session.metadata?.checkout_reference ?? undefined,
      paymentId: typeof session.payment_intent === 'string' ? session.payment_intent : (session.payment_intent?.id ?? undefined),
      amountCents: session.amount_total ?? undefined,
      currency: session.currency?.toUpperCase(),
    };
  }

  private stateOf(session: Stripe.Checkout.Session): CheckoutState {
    const paid = session.status === 'complete' && session.payment_status === 'paid';
    return {
      sessionId: session.id,
      status: paid ? 'PAID' : session.status === 'expired' ? 'EXPIRED' : 'OPEN',
      amountCents: session.amount_total ?? 0,
      currency: (session.currency ?? 'usd').toUpperCase(),
      paymentId: typeof session.payment_intent === 'string' ? session.payment_intent : (session.payment_intent?.id ?? null),
      checkoutReference: session.client_reference_id ?? session.metadata?.checkout_reference ?? null,
    };
  }

  private refundResult(refund: Stripe.Refund): RefundResult {
    if (refund.status === 'succeeded') return { refundId: refund.id, status: 'SUCCEEDED' };
    if (refund.status === 'failed' || refund.status === 'canceled') {
      return { refundId: refund.id, status: 'FAILED', failureMessage: cut(refund.failure_reason ?? undefined, 200) ?? 'The refund could not be made.' };
    }
    return { refundId: refund.id, status: 'PENDING' };
  }

  /** Never leaks provider details to callers; the detail goes to the log (without secrets). */
  private wrap(error: unknown, action: string): PaymentProviderError {
    if (error instanceof PaymentProviderError) return error;
    const e = error as { type?: string; code?: string; statusCode?: number; message?: string };
    if (e?.code === 'resource_missing') return new PaymentNotFoundError(`The payment provider has no such record ("${action}").`);
    this.logger.error(`Stripe ${action} failed: type=${e?.type ?? 'unknown'} code=${e?.code ?? '-'} status=${e?.statusCode ?? '-'}`);
    return new PaymentProviderError(`The payment provider could not complete "${action}".`);
  }
}