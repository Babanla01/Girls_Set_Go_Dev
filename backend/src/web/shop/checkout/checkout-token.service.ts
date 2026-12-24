/**
 * checkout-token.service.ts
 * ---------------------------------------------------------------------------
 * The link a customer holds to follow ONE checkout (see its status, cancel it) without an account.
 * token = HMAC(secret key, "checkout:" + reference). It cannot be guessed or forged, nothing secret is stored,
 * and it only ever opens the one checkout it was made for. It uses its own key, so it opens nothing else.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { Env } from '../../../config/env.validation';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I, easy to read out

@Injectable()
export class CheckoutTokenService {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    const configured = config.get('FILES_SIGNING_SECRET', { infer: true }) as string | undefined;
    const base: string = configured ?? (config.get('SESSION_SECRET', { infer: true }) as string);
    this.key = createHmac('sha256', base).update('girls-set-go:checkout-status:v1').digest();
  }

  /** A new random reference, "CHK-" and 10 characters (about 50 bits). */
  newReference(): string {
    const bytes = randomBytes(10);
    let out = 'CHK-';
    for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
    return out;
  }

  create(reference: string): string {
    return createHmac('sha256', this.key).update(reference).digest('base64url');
  }

  verify(reference: string, token: string): boolean {
    const given = Buffer.from(token);
    const expected = Buffer.from(this.create(reference));
    return /^CHK-[A-Z0-9]{10}$/.test(reference) && given.length === expected.length && timingSafeEqual(given, expected);
  }
}