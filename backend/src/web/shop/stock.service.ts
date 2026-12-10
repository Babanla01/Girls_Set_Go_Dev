/**
 * stock.service.ts
 * ---------------------------------------------------------------------------
 * The ONLY way a product's stock changes.
 *
 * Every change is a row in the stock ledger (shop_stock_movements). The database applies each row to the
 * product's balance in the same instant, locking the product, so:
 *   - the ledger and the balance can never disagree,
 *   - two people changing the same product take turns (never a lost update),
 *   - stock can never go below zero, nor below what is held for customers who are paying right now.
 * A ledger row can never be edited or deleted.
 *
 * "Back in stock": when a restock takes a sold-out product from nothing to something, everyone waiting for
 * it gets ONE email (queued in the same database transaction as the restock), and is then marked as told.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, ShopProductStatus, ShopStockMovementType } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { buildPage, toSkipTake, PaginationQueryDto } from '../../common/pagination/pagination';
import type { DbClient } from '../../common/types/db-client';
import type { Env } from '../../config/env.validation';
import { PrismaService } from '../../prisma/prisma.service';
import { typedTextProblem } from '../forms/form.constants';
import type { AdjustStockDto } from './dto/adjust-stock.dto';
import { MAX_ALERTS_PER_RESTOCK, productPath } from './shop.constants';

const ENTITY = 'shop_product';

@Injectable()
export class StockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Adds or removes units. Positive = new stock (RESTOCK, or a correction); negative = a correction (a reason is required). */
  async adjust(admin: AuthenticatedUser, productId: string, dto: AdjustStockDto, context: RequestContext) {
    const type = dto.delta > 0 && !dto.correction ? ShopStockMovementType.RESTOCK : ShopStockMovementType.ADJUSTMENT;
    if (type === ShopStockMovementType.ADJUSTMENT && !dto.reason) throw new BadRequestException('A correction needs a reason (for example "Damaged in storage").');
    const problem = dto.reason ? typedTextProblem('The reason', dto.reason, false) : null;
    if (problem) throw new BadRequestException(problem);

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "shop_products" WHERE id = ${productId}::uuid FOR UPDATE`);
      if (rows.length === 0) throw new NotFoundException('Product not found.');

      const before = await tx.shopProduct.findUniqueOrThrow({
        where: { id: productId },
        select: { name: true, slug: true, status: true, trackStock: true, allowNotifyMe: true, stockOnHand: true, stockReserved: true, stockAvailable: true },
      });
      if (!before.trackStock) throw new ConflictException('This product is not counted in stock.');

      const next = before.stockOnHand + dto.delta;
      if (next < 0) throw new ConflictException(`Only ${before.stockOnHand} in stock, so ${-dto.delta} cannot be removed.`);
      if (next < before.stockReserved) {
        throw new ConflictException(`${before.stockReserved} unit(s) are held for customers who are paying right now, so the stock cannot go below that.`);
      }

      const movement = await tx.shopStockMovement.create({
        data: { productId, type, delta: dto.delta, reason: dto.reason ?? null, actorId: admin.id },
        select: { id: true, balanceAfter: true },
      });

      const after = await tx.shopProduct.findUniqueOrThrow({ where: { id: productId }, select: { stockOnHand: true, stockReserved: true, stockAvailable: true } });
      let alertsQueued = 0;
      if (before.stockAvailable <= 0 && after.stockAvailable > 0 && before.status === ShopProductStatus.ACTIVE && before.allowNotifyMe) {
        alertsQueued = await this.queueBackInStock(tx, productId, before.name, before.slug);
      }

      await this.audit.record(
        { actorId: admin.id, action: 'shop.stock_adjusted', entityType: ENTITY, entityId: productId, metadata: { type, delta: dto.delta, balanceAfter: movement.balanceAfter, alertsQueued }, ipAddress: context.ipAddress },
        tx,
      );
      return { movementId: movement.id, type, delta: dto.delta, stock: { onHand: after.stockOnHand, reserved: after.stockReserved, available: after.stockAvailable }, alertsQueued };
    });
    return result;
  }

  /** The ledger of one product, newest first. */
  async movements(productId: string, query: PaginationQueryDto) {
    if (!(await this.prisma.shopProduct.count({ where: { id: productId } }))) throw new NotFoundException('Product not found.');
    const where = { productId };
    const [total, rows] = await Promise.all([
      this.prisma.shopStockMovement.count({ where }),
      this.prisma.shopStockMovement.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...toSkipTake(query),
        select: { id: true, type: true, delta: true, balanceAfter: true, reason: true, orderId: true, createdAt: true, actor: { select: { id: true, fullName: true } } },
      }),
    ]);
    return buildPage(rows.map((row) => ({ ...row, actor: row.actor ? { id: row.actor.id, name: row.actor.fullName } : null })), total, query);
  }

  /** Queues ONE "back in stock" email for each person waiting, and marks them as told. Returns how many. */
  private async queueBackInStock(tx: DbClient, productId: string, name: string, slug: string): Promise<number> {
    const waiting = await tx.shopStockAlert.findMany({
      where: { productId, notifiedAt: null },
      orderBy: { createdAt: 'asc' },
      take: MAX_ALERTS_PER_RESTOCK,
      select: { id: true, email: true },
    });
    if (waiting.length === 0) return 0;

    const productUrl = `${this.config.get('APP_URL', { infer: true }).replace(/\/+$/, '')}${productPath(slug)}`;
    for (const person of waiting) {
      await this.outbox.enqueue(
        { toEmail: person.email, template: 'back-in-stock', payload: { productName: name, productUrl }, entityType: 'shop_product', entityId: productId },
        tx,
      );
    }
    await tx.shopStockAlert.updateMany({ where: { id: { in: waiting.map((person) => person.id) } }, data: { notifiedAt: new Date() } });
    return waiting.length;
  }
}