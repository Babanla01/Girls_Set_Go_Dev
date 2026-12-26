/**
 * webhook.service.ts
 * ---------------------------------------------------------------------------
 * The one door the payment provider knocks on. In this order:
 *
 *   1. SIGNATURE   the message is checked against its signature using the ORIGINAL request bytes and the signing
 *                  secret from the environment. Anything else (forged, altered, too old, unsigned) is refused (400)
 *                  and nothing is read from it.
 *   2. ALREADY SEEN?  every provider message is recorded once by (provider, message id). A repeat is answered "ok"
 *                  and changes nothing - providers deliver the same message more than once.
 *   3. OURS?       a message about something that is not a shop payment (a donation on the same account) is
 *                  recorded and ignored.
 *   4. VERIFY      a "paid" message is NEVER believed on its own: we ask the provider directly for the state of that
 *                  payment page, and an order is created only if THAT answer says paid, for the exact amount and
 *                  currency of OUR saved checkout (orders.service.ts).
 *   5. THE REST    expiry, failure and refund messages update the checkout or refund; each step is safe to repeat.
 *
 * If something fails inside (a database or provider outage) the answer is an error (500), so the provider sends the
 * message again later. The order cannot be created twice: the database allows one order per checkout.
 */
import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { ShopWebhookStatus } from '@prisma/client';

import { PrismaService } from '../../../prisma/prisma.service';
import { CheckoutService } from '../checkout/checkout.service';
import { InvalidWebhookError, PaymentEvent, PaymentNotFoundError, PaymentProvider, WebhookHeaders } from '../payments/payment-provider';
import { OrdersService } from './orders.service';
import { RefundsService } from './refunds.service';

interface Result {
  status: ShopWebhookStatus;
  outcome: string;
  checkoutReference?: string;
}

@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentProvider,
    private readonly orders: OrdersService,
    private readonly checkouts: CheckoutService,
    private readonly refunds: RefundsService,
  ) {}

  async handle(providerName: string, rawBody: Buffer | undefined, headers: WebhookHeaders): Promise<{ received: true; duplicate?: boolean; outcome?: string }> {
    if (providerName !== this.payments.name) throw new NotFoundException();
    if (!rawBody) {
      // The server is not keeping the original bytes: the signature cannot be checked. Never fall back to guessing.
      this.logger.error('Webhook arrived without its raw body: is rawBody enabled in main.ts?');
      throw new InternalServerErrorException();
    }

    let event: PaymentEvent;
    try {
      event = this.payments.parseWebhook(rawBody, headers);
    } catch (error) {
      if (error instanceof InvalidWebhookError) {
        this.logger.warn(`Webhook refused: ${error.message}`);
        throw new BadRequestException('Invalid signature.');
      }
      throw error;
    }

    const seen = await this.prisma.shopWebhookEvent.findUnique({ where: { provider_eventId: { provider: event.provider, eventId: event.eventId } }, select: { id: true } });
    if (seen) return { received: true, duplicate: true };

    const result = await this.process(event);
    await this.record(event, result);
    return { received: true, outcome: result.outcome };
  }

  private async process(event: PaymentEvent): Promise<Result> {
    if (!event.isOurs) return { status: ShopWebhookStatus.IGNORED, outcome: 'Not a shop payment.' };

    switch (event.type) {
      case 'CHECKOUT_PAID':
        return this.paid(event);

      case 'CHECKOUT_EXPIRED':
      case 'CHECKOUT_FAILED': {
        const checkout = await this.find(event);
        if (!checkout) return { status: ShopWebhookStatus.IGNORED, outcome: 'No matching checkout.' };
        // Ask the provider what really happened: a "failure" or "expiry" message must never cancel a paid order.
        const state = await this.payments.retrieveCheckout(checkout.providerSessionId ?? event.sessionId!);
        if (state.status === 'PAID') return this.paid({ ...event, type: 'CHECKOUT_PAID' });
        await this.checkouts.close(checkout.id, event.type === 'CHECKOUT_EXPIRED' ? 'EXPIRED' : 'FAILED', event.type === 'CHECKOUT_FAILED' ? (event.failureReason ?? 'The payment failed.') : null);
        return { status: ShopWebhookStatus.PROCESSED, outcome: event.type === 'CHECKOUT_EXPIRED' ? 'Checkout expired; stock released.' : 'Checkout failed; stock released.', checkoutReference: checkout.reference };
      }

      case 'PAYMENT_ATTEMPT_FAILED': {
        // One card attempt failed; the customer may try again on the same page, so nothing is released.
        if (!event.checkoutReference) return { status: ShopWebhookStatus.IGNORED, outcome: 'No checkout reference.' };
        await this.prisma.shopCheckout.updateMany({ where: { reference: event.checkoutReference, status: 'OPEN' }, data: { lastFailure: (event.failureReason ?? 'The card attempt failed.').slice(0, 200) } });
        return { status: ShopWebhookStatus.PROCESSED, outcome: 'Card attempt failure noted.', checkoutReference: event.checkoutReference };
      }

      case 'REFUND_SUCCEEDED':
      case 'REFUND_FAILED': {
        const outcome = await this.refunds.applyProviderEvent(event);
        return { status: outcome.status as ShopWebhookStatus, outcome: outcome.outcome };
      }

      default:
        return { status: ShopWebhookStatus.IGNORED, outcome: 'Message type not used.' };
    }
  }

  private async paid(event: PaymentEvent): Promise<Result> {
    if (!event.sessionId) return { status: ShopWebhookStatus.IGNORED, outcome: 'No payment page id.' };

    // The independent check: ask the provider, do not believe the message.
    let state;
    try {
      state = await this.payments.retrieveCheckout(event.sessionId);
    } catch (error) {
      // A page the provider does not know is not ours: ignore it (retrying would never help). Outages still throw, so the provider retries.
      if (error instanceof PaymentNotFoundError) return { status: ShopWebhookStatus.IGNORED, outcome: 'The provider has no such payment page.' };
      throw error;
    }
    if (state.status !== 'PAID') {
      this.logger.warn(`A "paid" message for ${event.sessionId} was not confirmed by the provider (it says ${state.status}).`);
      return { status: ShopWebhookStatus.REVIEW, outcome: 'The provider did not confirm the payment.' };
    }
    if (event.amountCents !== undefined && event.amountCents !== state.amountCents) {
      this.logger.warn(`Message amount ${event.amountCents} differs from the provider's own ${state.amountCents} for ${event.sessionId}; using the provider's.`);
    }

    const outcome = await this.orders.settlePaid({ provider: this.payments.name, state, source: 'webhook' });
    switch (outcome.kind) {
      case 'ORDER_CREATED':
        return { status: ShopWebhookStatus.PROCESSED, outcome: `Order ${outcome.orderNumber} created.`, checkoutReference: state.checkoutReference ?? undefined };
      case 'ALREADY_ORDERED':
        return { status: ShopWebhookStatus.PROCESSED, outcome: `Order ${outcome.orderNumber} already existed.`, checkoutReference: state.checkoutReference ?? undefined };
      case 'REVIEW':
        return { status: ShopWebhookStatus.REVIEW, outcome: outcome.reason.slice(0, 300), checkoutReference: state.checkoutReference ?? undefined };
      default:
        return { status: ShopWebhookStatus.IGNORED, outcome: 'No matching checkout.' };
    }
  }

  private find(event: PaymentEvent) {
    if (event.sessionId) return this.prisma.shopCheckout.findUnique({ where: { providerSessionId: event.sessionId }, select: { id: true, reference: true, providerSessionId: true } });
    if (event.checkoutReference) return this.prisma.shopCheckout.findUnique({ where: { reference: event.checkoutReference }, select: { id: true, reference: true, providerSessionId: true } });
    return Promise.resolve(null);
  }

  /** Remembers the message. A second copy arriving at the same moment is simply ignored. */
  private async record(event: PaymentEvent, result: Result): Promise<void> {
    try {
      await this.prisma.shopWebhookEvent.create({
        data: { provider: event.provider, eventId: event.eventId.slice(0, 255), type: event.type, status: result.status, outcome: result.outcome.slice(0, 300), checkoutReference: result.checkoutReference ?? null },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
    }
  }
}