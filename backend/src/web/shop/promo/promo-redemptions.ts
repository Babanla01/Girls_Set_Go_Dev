/**
 * promo-redemptions.ts
 * ---------------------------------------------------------------------------
 * The three moments in the life of ONE use of a promo code, as small steps inside the caller's transaction
 * (so a use exists, changes and ends together with the checkout or order that justifies it):
 *
 *   take      when the customer is sent to pay: the use is HELD. The DATABASE refuses it if the code is paused,
 *             not started, ended, fully used, or already used by this email (taking turns per code, so two people
 *             can never both take the last use).
 *   release   the payment did not happen (expired, cancelled, failed): the use is given back.
 *   use       an order was made: the use is USED and points to the order. A payment that arrives after the hold ran
 *             out is still honoured (RELEASED -> USED), because the customer did pay the discounted price.
 * A refund does NOT give a use back.
 */
import { ConflictException } from '@nestjs/common';

import type { DbClient } from '../../../common/types/db-client';

export async function takeRedemption(tx: DbClient, input: { promoId: string; checkoutId: string; email: string; savedCents: number }): Promise<void> {
  await tx.shopPromoRedemption.create({ data: { promoId: input.promoId, checkoutId: input.checkoutId, email: input.email, savedCents: input.savedCents } });
}

export async function releaseRedemption(tx: DbClient, checkoutId: string): Promise<void> {
  await tx.shopPromoRedemption.updateMany({ where: { checkoutId, status: 'HELD' }, data: { status: 'RELEASED' } });
}

export async function useRedemption(tx: DbClient, checkoutId: string, orderId: string): Promise<void> {
  await tx.shopPromoRedemption.updateMany({ where: { checkoutId, status: { in: ['HELD', 'RELEASED'] } }, data: { status: 'USED', orderId } });
}

/** A readable reason when the database refused a use of a code, or null if it was some other error. */
export function promoRefusal(error: unknown): ConflictException | null {
  const text = (error as { message?: string })?.message ?? '';
  if (/fully used/.test(text)) return new ConflictException('This code has just been fully used.');
  if (/already been used with this email/.test(text)) return new ConflictException('You have already used this code.');
  if (/not active|not valid right now|does not exist/.test(text)) return new ConflictException('This code is no longer valid.');
  return null;
}