/**
 * stock-alerts.service.ts
 * ---------------------------------------------------------------------------
 * "Tell me when it is back in stock" on a sold-out product page.
 *
 *  - The visitor gives an email address; when the product is restocked she gets ONE email (see stock.service.ts).
 *  - A robot that fills the hidden trap field gets the normal answer and nothing is saved.
 *  - The answer is always the same, whatever happened (already waiting, product in stock, too many requests),
 *    so the form reveals nothing about the system or about who is waiting.
 *  - One address can wait for at most 5 sold-out products at once, so the form cannot be used to flood anyone.
 */
import { Injectable } from '@nestjs/common';
import { ShopProductStatus } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { MAX_PENDING_ALERTS_PER_EMAIL } from './shop.constants';
import type { StockAlertDto } from './dto/stock-alert.dto';

export const STOCK_ALERT_THANKS = {
  ok: true as const,
  message: "Thank you! We'll email you once, as soon as it's back in stock.",
};

@Injectable()
export class StockAlertsService {
  constructor(private readonly prisma: PrismaService) {}

  async subscribe(slug: string, dto: StockAlertDto) {
    if (dto.companyWebsite && dto.companyWebsite.trim() !== '') return STOCK_ALERT_THANKS;

    const product = await this.prisma.shopProduct.findFirst({
      where: { slug, status: ShopProductStatus.ACTIVE, allowNotifyMe: true, trackStock: true, stockAvailable: { lte: 0 } },
      select: { id: true },
    });
    if (!product) return STOCK_ALERT_THANKS;

    const waiting = await this.prisma.shopStockAlert.count({ where: { email: dto.email, notifiedAt: null } });
    if (waiting >= MAX_PENDING_ALERTS_PER_EMAIL) return STOCK_ALERT_THANKS;

    // Already waiting for this product: nothing to do. Told before: she can ask again.
    const existing = await this.prisma.shopStockAlert.findUnique({ where: { productId_email: { productId: product.id, email: dto.email } }, select: { id: true, notifiedAt: true } });
    if (existing && existing.notifiedAt === null) return STOCK_ALERT_THANKS;

    if (existing) await this.prisma.shopStockAlert.update({ where: { id: existing.id }, data: { notifiedAt: null, createdAt: new Date() } });
    else await this.prisma.shopStockAlert.create({ data: { productId: product.id, email: dto.email } });
    return STOCK_ALERT_THANKS;
  }
}