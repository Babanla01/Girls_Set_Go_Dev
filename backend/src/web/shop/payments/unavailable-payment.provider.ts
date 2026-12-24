/**
 * unavailable-payment.provider.ts
 * ---------------------------------------------------------------------------
 * The provider used when payments are NOT possible (for example the pretend provider in production). It refuses
 * everything, so the shop fails closed: the checkout answers "payments are not available" and nothing is charged.
 */
import { ServiceUnavailableException } from '@nestjs/common';

import { InvalidWebhookError, PaymentProvider } from './payment-provider';

export class UnavailablePaymentProvider extends PaymentProvider {
  readonly name = 'unavailable';

  constructor(readonly reason: string) {
    super();
  }

  private refuse(): never {
    throw new ServiceUnavailableException('Payments are not available right now.');
  }

  createCheckout(): never {
    return this.refuse();
  }
  retrieveCheckout(): never {
    return this.refuse();
  }
  expireCheckout(): never {
    return this.refuse();
  }
  refund(): never {
    return this.refuse();
  }
  parseWebhook(): never {
    throw new InvalidWebhookError(this.reason);
  }
}