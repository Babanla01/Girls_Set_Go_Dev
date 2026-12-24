/**
 * payment-provider.factory.ts
 * ---------------------------------------------------------------------------
 * Chooses the payment provider from the environment (PAYMENT_PROVIDER), and fails CLOSED:
 *
 *   mock    the pretend provider - ONLY outside production. In production it becomes "unavailable", so a
 *           production server can never pretend to take a payment.
 *   stripe  Stripe, with the keys from the environment. A live key is refused unless PAYMENTS_GO_LIVE=true
 *           (env.validation.ts enforces this at start-up; it is checked again here as a second lock).
 *
 * To add another provider (for example Paystack), add its name to PAYMENT_PROVIDER in env.validation.ts and one
 * `case` below.
 */
import type { ConfigService } from '@nestjs/config';

import type { Env } from '../../../config/env.validation';
import { MockPaymentProvider } from './mock-payment.provider';
import { PaymentProvider } from './payment-provider';
import { StripePaymentProvider } from './stripe-payment.provider';
import { UnavailablePaymentProvider } from './unavailable-payment.provider';

export function createPaymentProvider(config: ConfigService<Env, true>): PaymentProvider {
  const kind = config.get('PAYMENT_PROVIDER', { infer: true });
  const production = config.get('NODE_ENV', { infer: true }) === 'production';

  switch (kind) {
    case 'stripe': {
      const secretKey = config.get('STRIPE_SECRET_KEY', { infer: true }) as string | undefined;
      const webhookSecret = config.get('STRIPE_WEBHOOK_SECRET', { infer: true }) as string | undefined;
      const goLive = config.get('PAYMENTS_GO_LIVE', { infer: true }) as boolean;
      if (!secretKey || !webhookSecret) return new UnavailablePaymentProvider('Stripe is not configured.');
      if (/_live_/.test(secretKey) && !goLive) return new UnavailablePaymentProvider('A live Stripe key needs PAYMENTS_GO_LIVE=true.');
      return new StripePaymentProvider({ secretKey, webhookSecret });
    }
    case 'mock':
    default:
      return production ? new UnavailablePaymentProvider('The pretend payment provider is not allowed in production.') : new MockPaymentProvider();
  }
}