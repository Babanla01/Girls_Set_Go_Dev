/**
 * shop-preview-token.service.ts
 * ---------------------------------------------------------------------------
 * A short-lived link that lets an admin look at a product that is not on sale yet ("Preview on shop").
 * The link carries "<product id>.<expiry>.<signature>"; it cannot be forged, and it expires after an hour.
 * It uses its own key, so a link from another feature can never open a product.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Env } from '../../config/env.validation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIFETIME_MS = 60 * 60 * 1000;

@Injectable()
export class ShopPreviewTokenService {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    const configured = config.get('FILES_SIGNING_SECRET', { infer: true }) as string | undefined;
    const base: string = configured ?? (config.get('SESSION_SECRET', { infer: true }) as string);
    this.key = createHmac('sha256', base).update('girls-set-go:shop-preview:v1').digest();
  }

  create(productId: string, now = Date.now()): { token: string; expiresAt: Date } {
    const expires = now + LIFETIME_MS;
    const body = `${productId}.${expires}`;
    return { token: `${body}.${this.sign(body)}`, expiresAt: new Date(expires) };
  }

  /** The product id inside a genuine, unexpired token; null otherwise. */
  verify(token: string, now = Date.now()): string | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [id, expires, signature] = parts;
    const given = Buffer.from(signature);
    const expected = Buffer.from(this.sign(`${id}.${expires}`));
    if (!UUID.test(id) || !/^\d{10,16}$/.test(expires) || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return Number(expires) > now ? id : null;
  }

  private sign(body: string): string {
    return createHmac('sha256', this.key).update(body).digest('base64url');
  }
}