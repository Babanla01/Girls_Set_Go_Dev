/**
 * mock-payment.provider.ts
 * ---------------------------------------------------------------------------
 * A PRETEND payment provider for development and tests. It behaves like a real one: payment pages with ids,
 * messages that are SIGNED and checked on the original bytes, refunds that can succeed, stay pending or fail.
 *
 * SAFETY: it can never take a payment in production (the factory refuses to create it there), and it never
 * touches the internet or any real money.
 *
 * For tests and manual trials it can play the customer: simulate(sessionId, 'PAID') returns the signed message
 * the provider would have sent, which you feed to the webhook exactly as a real provider would.
 */
import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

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

export const MOCK_SIGNING_SECRET = 'mock-signing-secret-for-development-only';
const TOLERANCE_SECONDS = 300;

interface MockSession {
  id: string;
  reference: string;
  amountCents: number;
  currency: string;
  status: 'OPEN' | 'PAID' | 'EXPIRED';
  paymentId: string | null;
}

interface MockRefund {
  id: string;
  paymentId: string;
  amountCents: number;
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED';
}

export type SimulatedOutcome = 'PAID' | 'EXPIRED' | 'FAILED' | 'ATTEMPT_FAILED';

@Injectable()
export class MockPaymentProvider extends PaymentProvider {
  readonly name = 'mock';

  private readonly sessions = new Map<string, MockSession>();
  private readonly refunds = new Map<string, MockRefund>();
  private readonly idempotent = new Map<string, unknown>();
  private eventCounter = 0;

  /** What the next refunds do (a test knob). */
  refundMode: 'SUCCEED' | 'PENDING' | 'FAIL' = 'SUCCEED';
  /** Makes every call fail like a network outage (a test knob). */
  offline = false;

  private requireOnline(): void {
    if (this.offline) throw new PaymentProviderError('The mock provider is offline.');
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout> {
    this.requireOnline();
    assertTotalsAddUp(input);
    const remembered = this.idempotent.get(`checkout:${input.idempotencyKey}`) as CreatedCheckout | undefined;
    if (remembered) return remembered;

    const id = `mock_cs_${randomBytes(10).toString('hex')}`;
    this.sessions.set(id, { id, reference: input.reference, amountCents: input.totalCents, currency: input.currency, status: 'OPEN', paymentId: null });
    const created = { sessionId: id, redirectUrl: `https://mock-pay.invalid/pay/${id}` };
    this.idempotent.set(`checkout:${input.idempotencyKey}`, created);
    return created;
  }

  async retrieveCheckout(sessionId: string): Promise<CheckoutState> {
    this.requireOnline();
    const session = this.sessions.get(sessionId);
    if (!session) throw new PaymentNotFoundError('Unknown payment page.');
    return {
      sessionId,
      status: session.status,
      amountCents: session.amountCents,
      currency: session.currency,
      paymentId: session.paymentId,
      checkoutReference: session.reference,
    };
  }

  async expireCheckout(sessionId: string): Promise<ExpireResult> {
    this.requireOnline();
    const session = this.sessions.get(sessionId);
    if (!session) throw new PaymentNotFoundError('Unknown payment page.');
    if (session.status === 'PAID') return 'ALREADY_PAID';
    if (session.status === 'EXPIRED') return 'ALREADY_EXPIRED';
    session.status = 'EXPIRED';
    return 'EXPIRED';
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    this.requireOnline();
    const remembered = this.idempotent.get(`refund:${request.idempotencyKey}`) as RefundResult | undefined;
    if (remembered) return remembered;

    const id = `mock_re_${randomBytes(8).toString('hex')}`;
    const status = this.refundMode === 'SUCCEED' ? 'SUCCEEDED' : this.refundMode === 'PENDING' ? 'PENDING' : 'FAILED';
    this.refunds.set(id, { id, paymentId: request.paymentId, amountCents: request.amountCents, status });
    const result: RefundResult = { refundId: id, status, ...(status === 'FAILED' ? { failureMessage: 'The mock provider declined the refund.' } : {}) };
    this.idempotent.set(`refund:${request.idempotencyKey}`, result);
    return result;
  }

  // ------------------------------------------------------------------ webhooks

  /** Signs a message the way this provider's real counterpart would. */
  sign(rawBody: Buffer, at = Math.floor(Date.now() / 1000), secret = MOCK_SIGNING_SECRET): WebhookHeaders {
    const signature = createHmac('sha256', secret).update(`${at}.`).update(rawBody).digest('hex');
    return { 'x-mock-signature': `t=${at},v1=${signature}` };
  }

  parseWebhook(rawBody: Buffer, headers: WebhookHeaders): PaymentEvent {
    const header = headerValue(headers, 'x-mock-signature');
    const match = header ? /^t=(\d+),v1=([a-f0-9]{64})$/.exec(header) : null;
    if (!match) throw new InvalidWebhookError('Missing or malformed signature.');

    const expected = Buffer.from(createHmac('sha256', MOCK_SIGNING_SECRET).update(`${match[1]}.`).update(rawBody).digest('hex'));
    const given = Buffer.from(match[2]);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new InvalidWebhookError('Signature does not match.');
    if (Math.abs(Date.now() / 1000 - Number(match[1])) > TOLERANCE_SECONDS) throw new InvalidWebhookError('The message is too old.');

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new InvalidWebhookError('Not valid JSON.');
    }

    const type = String(body.type ?? '');
    const base = { provider: this.name, eventId: String(body.id ?? ''), isOurs: body.ours !== false };
    if (!base.eventId) throw new InvalidWebhookError('No event id.');

    const common = {
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
      checkoutReference: typeof body.reference === 'string' ? body.reference : undefined,
      paymentId: typeof body.paymentId === 'string' ? body.paymentId : undefined,
      amountCents: typeof body.amountCents === 'number' ? body.amountCents : undefined,
      currency: typeof body.currency === 'string' ? body.currency : undefined,
      failureReason: typeof body.failureReason === 'string' ? body.failureReason : undefined,
      refundId: typeof body.refundId === 'string' ? body.refundId : undefined,
      ourRefundId: typeof body.ourRefundId === 'string' ? body.ourRefundId : undefined,
    };
    const map: Record<string, PaymentEvent['type']> = {
      'checkout.paid': 'CHECKOUT_PAID',
      'checkout.expired': 'CHECKOUT_EXPIRED',
      'checkout.failed': 'CHECKOUT_FAILED',
      'payment.attempt_failed': 'PAYMENT_ATTEMPT_FAILED',
      'refund.succeeded': 'REFUND_SUCCEEDED',
      'refund.failed': 'REFUND_FAILED',
    };
    return { ...base, ...common, type: map[type] ?? 'IGNORED' };
  }

  // ----------------------------------------------------- playing the customer

  private nextEventId(): string {
    this.eventCounter += 1;
    return `mock_evt_${Date.now()}_${this.eventCounter}`;
  }

  private envelope(body: Record<string, unknown>, at?: number): { rawBody: Buffer; headers: WebhookHeaders } {
    const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
    return { rawBody, headers: this.sign(rawBody, at) };
  }

  /**
   * Plays the customer (and returns the signed message the provider would send).
   * Options let a test lie in the message ("claimed" values) to prove the shop checks the provider directly.
   */
  simulate(sessionId: string, outcome: SimulatedOutcome, options: { eventId?: string; claimedAmountCents?: number; claimedCurrency?: string; ours?: boolean; failureReason?: string } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new PaymentNotFoundError('Unknown payment page.');

    if (outcome === 'PAID') {
      session.status = 'PAID';
      session.paymentId = session.paymentId ?? `mock_pi_${randomBytes(8).toString('hex')}`;
    } else if (outcome === 'EXPIRED' || outcome === 'FAILED') {
      if (session.status === 'OPEN') session.status = 'EXPIRED';
    }

    const type = outcome === 'PAID' ? 'checkout.paid' : outcome === 'EXPIRED' ? 'checkout.expired' : outcome === 'FAILED' ? 'checkout.failed' : 'payment.attempt_failed';
    return this.envelope({
      id: options.eventId ?? this.nextEventId(),
      type,
      sessionId,
      reference: session.reference,
      paymentId: session.paymentId ?? undefined,
      amountCents: options.claimedAmountCents ?? session.amountCents,
      currency: options.claimedCurrency ?? session.currency,
      failureReason: options.failureReason ?? (outcome === 'FAILED' || outcome === 'ATTEMPT_FAILED' ? 'Your card was declined.' : undefined),
      ours: options.ours ?? true,
    });
  }

  /** The message for a refund that finished (for refunds left PENDING, or made in the provider's own dashboard). */
  simulateRefund(refundId: string, outcome: 'SUCCEEDED' | 'FAILED', options: { eventId?: string; ourRefundId?: string } = {}) {
    const refund = this.refunds.get(refundId);
    if (!refund) throw new PaymentNotFoundError('Unknown refund.');
    refund.status = outcome;
    return this.envelope({
      id: options.eventId ?? this.nextEventId(),
      type: outcome === 'SUCCEEDED' ? 'refund.succeeded' : 'refund.failed',
      refundId,
      ourRefundId: options.ourRefundId,
      paymentId: refund.paymentId,
      amountCents: refund.amountCents,
      currency: 'USD',
    });
  }

  /** A refund made behind the shop's back, in the provider's own dashboard. */
  simulateExternalRefund(paymentId: string, amountCents: number) {
    const id = `mock_re_${randomBytes(8).toString('hex')}`;
    this.refunds.set(id, { id, paymentId, amountCents, status: 'SUCCEEDED' });
    return this.envelope({ id: this.nextEventId(), type: 'refund.succeeded', refundId: id, paymentId, amountCents, currency: 'USD' });
  }

  /** A message with an arbitrary body, correctly signed (to test that we reject what we should). */
  signedRaw(body: Record<string, unknown>, at?: number) {
    return this.envelope(body, at);
  }
}