/**
 * dev-mock-payments.controller.ts
 * ---------------------------------------------------------------------------
 * A "play the customer" panel for the PRETEND payment provider, so the whole shop can be tried by hand before any
 * real keys exist. It is admin-only AND answers "not found" unless the provider is the mock AND the server is not
 * in production: it cannot be used to fake a payment on a real server.
 *
 *   POST /api/v1/dev/mock-payments/:sessionId/pay              the customer pays
 *   POST /api/v1/dev/mock-payments/:sessionId/expire           the payment page times out
 *   POST /api/v1/dev/mock-payments/:sessionId/fail             the payment fails for good
 *   POST /api/v1/dev/mock-payments/:sessionId/attempt-failed   one card attempt fails (she may try again)
 *   POST /api/v1/dev/mock-payments/refunds/:refundId/succeed   a pending refund finishes (or /fail)
 *
 * Each call builds the SIGNED message the provider would send and feeds it to the real webhook code.
 */
import { Controller, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { IsIn, IsString, Matches } from 'class-validator';

import { Roles } from '../../../auth/decorators/roles.decorator';
import type { Env } from '../../../config/env.validation';
import { WebhookService } from '../orders/webhook.service';
import { MockPaymentProvider } from './mock-payment.provider';
import { PaymentProvider } from './payment-provider';

class SessionParam {
  @IsString()
  @Matches(/^mock_cs_[a-f0-9]{20}$/)
  sessionId!: string;
}

class RefundParam {
  @IsString()
  @Matches(/^mock_re_[a-f0-9]{16}$/)
  refundId!: string;

  @IsIn(['succeed', 'fail'])
  outcome!: 'succeed' | 'fail';
}

@Roles(Role.ADMIN)
@Controller('dev/mock-payments')
export class DevMockPaymentsController {
  constructor(
    private readonly payments: PaymentProvider,
    private readonly webhooks: WebhookService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private mock(): MockPaymentProvider {
    if (!(this.payments instanceof MockPaymentProvider) || this.config.get('NODE_ENV', { infer: true }) === 'production') throw new NotFoundException();
    return this.payments;
  }

  @Post('refunds/:refundId/:outcome')
  @HttpCode(200)
  refund(@Param() params: RefundParam) {
    const message = this.mock().simulateRefund(params.refundId, params.outcome === 'succeed' ? 'SUCCEEDED' : 'FAILED');
    return this.webhooks.handle('mock', message.rawBody, message.headers);
  }

  @Post(':sessionId/pay')
  @HttpCode(200)
  pay(@Param() params: SessionParam) {
    return this.play(params.sessionId, 'PAID');
  }

  @Post(':sessionId/expire')
  @HttpCode(200)
  expire(@Param() params: SessionParam) {
    return this.play(params.sessionId, 'EXPIRED');
  }

  @Post(':sessionId/fail')
  @HttpCode(200)
  fail(@Param() params: SessionParam) {
    return this.play(params.sessionId, 'FAILED');
  }

  @Post(':sessionId/attempt-failed')
  @HttpCode(200)
  attemptFailed(@Param() params: SessionParam) {
    return this.play(params.sessionId, 'ATTEMPT_FAILED');
  }

  private play(sessionId: string, outcome: 'PAID' | 'EXPIRED' | 'FAILED' | 'ATTEMPT_FAILED') {
    const message = this.mock().simulate(sessionId, outcome);
    return this.webhooks.handle('mock', message.rawBody, message.headers);
  }
}