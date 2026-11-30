/**
 * notify-me-token.service.ts
 * ---------------------------------------------------------------------------
 * The unsubscribe link in every notify-me email.
 *
 * The link carries "<signup id>.<signature>". The signature is made with a secret key, so it cannot
 * be forged or guessed, and NOTHING secret is stored in the database: the same link can be rebuilt
 * for every email we send. A link opens exactly one person's unsubscribe and nothing else.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Env } from '../../config/env.validation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class NotifyMeTokenService {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    const configured = config.get('FILES_SIGNING_SECRET', { infer: true }) as string | undefined;
    const base: string = configured ?? (config.get('SESSION_SECRET', { infer: true }) as string);
    // A separate key for this one job, so this token can never be used for anything else.
    this.key = createHmac('sha256', base).update('girls-set-go:notify-me-unsubscribe:v1').digest();
  }

  create(signupId: string): string {
    return `${signupId}.${this.sign(signupId)}`;
  }

  /** The signup id inside a genuine token; null otherwise. */
  verify(token: string): string | null {
    const separator = token.lastIndexOf('.');
    if (separator < 1) return null;

    const id = token.slice(0, separator);
    const given = Buffer.from(token.slice(separator + 1));
    const expected = Buffer.from(this.sign(id));
    if (!UUID.test(id) || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return id;
  }

  private sign(id: string): string {
    return createHmac('sha256', this.key).update(id).digest('base64url');
  }
}