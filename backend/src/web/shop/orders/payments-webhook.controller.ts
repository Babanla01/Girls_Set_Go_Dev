/**
 * payments-webhook.controller.ts
 * ---------------------------------------------------------------------------
 *   POST /api/v1/webhooks/payments/:provider      (for example /webhooks/payments/stripe)
 *
 * The address you give the payment provider ("webhook endpoint"). It has no sign-in: its protection is the
 * provider's SIGNATURE, checked on the ORIGINAL request bytes (webhook.service.ts). It needs `rawBody: true` in
 * main.ts. Providers retry on any non-2xx answer, which is what we want when something inside failed.
 */
import { Controller, Headers, HttpCode, Param, Post, RawBodyRequest, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { IsString, Matches } from 'class-validator';

import { Public } from '../../../auth/decorators/public.decorator';
import { WebhookService } from './webhook.service';

class ProviderParam {
  @IsString()
  @Matches(/^[a-z]{3,20}$/)
  provider!: string;
}

@Public()
@SkipThrottle()
@Controller('webhooks/payments')
export class PaymentsWebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post(':provider')
  @HttpCode(200)
  handle(@Param() params: ProviderParam, @Req() req: RawBodyRequest<Request>, @Headers() headers: Record<string, string | string[] | undefined>) {
    return this.webhooks.handle(params.provider, req.rawBody, headers);
  }
}