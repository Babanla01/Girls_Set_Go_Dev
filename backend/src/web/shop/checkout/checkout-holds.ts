/**
 * checkout-holds.ts
 * ---------------------------------------------------------------------------
 * The stock held for someone who is paying (your lock-and-restore rule), as small all-or-nothing steps.
 *
 *   holdStock      "reserve" units: stock_reserved goes up, but ONLY if enough is available, decided inside the
 *                  database in one step (so two people can never both get the last unit)
 *   releaseHolds   put the held units back (a checkout that expired, was cancelled or failed)
 *
 * Products are always handled in the same order (by id), so two checkouts that share products can never wait on
 * each other forever. Both functions run inside the caller's transaction: a hold exists if and only if the
 * checkout row that justifies it does.
 */
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { DbClient } from '../../../common/types/db-client';

const logger = new Logger('CheckoutHolds');

export class HoldFailedError extends Error {
  constructor(readonly productId: string) {
    super('Not enough stock.');
  }
}

/** Locks the product rows (in a fixed order) so what is read next cannot change underneath us. */
export async function lockProducts(tx: DbClient, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "shop_products" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR UPDATE`);
}

export async function holdStock(tx: DbClient, lines: { productId: string; quantity: number }[]): Promise<void> {
  for (const line of [...lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
    const changed = await tx.$executeRaw(
      Prisma.sql`UPDATE "shop_products"
                    SET "stock_reserved" = "stock_reserved" + ${line.quantity}, "updated_at" = CURRENT_TIMESTAMP
                  WHERE "id" = ${line.productId}::uuid AND "track_stock" AND "stock_available" >= ${line.quantity}`,
    );
    if (changed === 0) throw new HoldFailedError(line.productId);
  }
}

export async function releaseHolds(tx: DbClient, checkoutId: string): Promise<void> {
  const items = await tx.shopCheckoutItem.findMany({
    where: { checkoutId, held: true },
    orderBy: { productId: 'asc' },
    select: { productId: true, quantity: true },
  });
  for (const item of items) {
    const changed = await tx.$executeRaw(
      Prisma.sql`UPDATE "shop_products"
                    SET "stock_reserved" = "stock_reserved" - ${item.quantity}, "updated_at" = CURRENT_TIMESTAMP
                  WHERE "id" = ${item.productId}::uuid AND "stock_reserved" >= ${item.quantity}`,
    );
    // Should never happen. If it does, a hold was already gone: say so loudly instead of making stock negative.
    if (changed === 0) logger.error(`Could not release ${item.quantity} held unit(s) of product ${item.productId} for checkout ${checkoutId}.`);
  }
}