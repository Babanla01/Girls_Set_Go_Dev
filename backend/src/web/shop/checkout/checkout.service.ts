/**
 * checkout.service.ts
 * ---------------------------------------------------------------------------
 * From "Pay" to a payment page, and everything that can end it.
 *
 * START   validates the request, prices the cart on the server, then - in ONE database transaction - locks the
 *         products, prices again from the locked rows, holds the stock and saves the checkout (the customer's
 *         details and a frozen copy of the cart and prices). Only then is the provider asked for a payment page.
 *         If the provider fails, the hold is undone. No order exists yet: orders are created only from a payment
 *         that was verified (orders.service.ts).
 * STATUS  the customer follows her checkout with a signed link (no account): pending / paid (order number) /
 *         expired / cancelled / failed, with her saved details so she can try again.
 * CANCEL  she comes back from the payment page: the page is closed and the held stock goes back. If it turns out
 *         she had already paid, nothing is cancelled and the order is created.
 * EXPIRE  checkouts nobody finished are closed and their stock released, after asking the provider whether they
 *         were secretly paid (this also repairs a webhook that never arrived). Runs lazily when stock is wanted
 *         and from the scheduled command (npm run shop:expire-checkouts).
 *
 * A PROMO CODE, if she has one: the server resolves it, works out the discount itself, and takes a use of the code
 * in the same transaction as the stock hold (the database refuses a use that would break the code's limits). The use
 * is given back whenever the checkout ends without an order.
 *
 * Protections: strict rate limit; at most 2 unfinished checkouts per email address; a double click returns the
 * same payment page instead of holding the stock twice; a hidden trap field for robots.
 */
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, ShopCheckoutStatus, ShopDeliveryMethod } from '@prisma/client';
import { createHash } from 'node:crypto';

import type { Env } from '../../../config/env.validation';
import { SettingsService } from '../../../platform/settings/settings.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { typedTextProblem } from '../../forms/form.constants';
import { OrdersService } from '../orders/orders.service';
import { PaymentProvider, PaymentProviderError } from '../payments/payment-provider';
import { releaseRedemption, takeRedemption, promoRefusal } from '../promo/promo-redemptions';
import type { PromoRule } from '../promo/promo.rules';
import { PromoService } from '../promo/promo.service';
import { UnavailablePaymentProvider } from '../payments/unavailable-payment.provider';
import { CartQuote, CartRequest, CartService, priceCart } from './cart.service';
import { CHECKOUT_CANCEL_PATH, CHECKOUT_RETURN_PATH, EXPIRY_GRACE_MINUTES, HOLD_MINUTES, MAX_OPEN_CHECKOUTS_PER_EMAIL } from './checkout.constants';
import { HoldFailedError, holdStock, lockProducts, releaseHolds } from './checkout-holds';
import { CheckoutTokenService } from './checkout-token.service';
import type { StartCheckoutDto } from './dto/start-checkout.dto';

const MINUTE = 60_000;

const statusLabel = (status: ShopCheckoutStatus) => (status === 'OPEN' ? 'PENDING' : status);

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cart: CartService,
    private readonly tokens: CheckoutTokenService,
    private readonly payments: PaymentProvider,
    private readonly settings: SettingsService,
    private readonly orders: OrdersService,
    private readonly promos: PromoService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // -------------------------------------------------------------------- start

  async start(dto: StartCheckoutDto) {
    if (dto.companyWebsite && dto.companyWebsite.trim() !== '') throw new BadRequestException('Please try again.');
    this.checkTexts(dto);

    const shop = await this.settings.getGroup('shop');
    if (!shop['shop.enabled']) throw new NotFoundException('The shop is not open yet.');
    if (this.payments instanceof UnavailablePaymentProvider) throw new ServiceUnavailableException('Payments are not available right now.');

    const request: CartRequest = { items: dto.items.map((i) => ({ productId: i.productId, quantity: i.quantity })), delivery: dto.delivery };
    const productIds = request.items.map((item) => item.productId);

    // Stock held by checkouts nobody finished must not keep this customer out.
    await this.releaseExpiredFor(productIds);

    const rules = await this.cart.rules();
    let promoRule: PromoRule | null = null;
    if (dto.promoCode) {
      const resolved = await this.promos.resolve(dto.promoCode, dto.email);
      if ('issue' in resolved) throw new ConflictException({ message: resolved.issue.message, issues: [resolved.issue], error: 'Conflict', statusCode: 409 });
      promoRule = resolved.rule;
    }
    const quote = priceCart(await this.cart.loadProducts(productIds), request, rules, promoRule);
    if (!quote.canCheckout) throw this.conflict('Some items in your cart need attention.', quote);

    const address = this.addressFor(quote.delivery, dto);
    const email = dto.email;
    const cartHash = createHash('sha256')
      .update(JSON.stringify({ items: [...request.items].sort((a, b) => a.productId.localeCompare(b.productId)), delivery: quote.delivery, total: quote.totalCents, email, promo: promoRule?.code ?? null }))
      .digest('hex');

    // A double click: hand back the page that already exists.
    const existing = await this.prisma.shopCheckout.findFirst({
      where: { cartHash, status: ShopCheckoutStatus.OPEN, expiresAt: { gt: new Date() }, providerSessionId: { not: null } },
    });
    if (existing) return this.startedView(existing);

    const open = await this.prisma.shopCheckout.count({ where: { customerEmail: email, status: ShopCheckoutStatus.OPEN, expiresAt: { gt: new Date() } } });
    if (open >= MAX_OPEN_CHECKOUTS_PER_EMAIL) {
      throw new ConflictException('You already have a checkout waiting for payment. Please finish it, or wait a few minutes and try again.');
    }

    const checkout = await this.createCheckout(dto, request, rules, quote, address, cartHash, promoRule);

    try {
      const created = await this.payments.createCheckout({
        checkoutId: checkout.id,
        reference: checkout.reference,
        customerEmail: checkout.customerEmail,
        lines: checkout.items.map((item) => ({ name: item.name, unitAmountCents: item.unitPriceCents, quantity: item.quantity })),
        shippingCents: checkout.shippingCents,
        taxCents: checkout.taxCents,
        discountCents: checkout.discountCents,
        discountLabel: checkout.promoCode ?? undefined,
        totalCents: checkout.totalCents,
        currency: checkout.currency,
        successUrl: this.returnUrl(CHECKOUT_RETURN_PATH, 'ref', checkout.reference),
        cancelUrl: this.returnUrl(CHECKOUT_CANCEL_PATH, 'cancelled', checkout.reference),
        expiresAt: checkout.expiresAt,
        idempotencyKey: `checkout:${checkout.id}`,
      });
      const updated = await this.prisma.shopCheckout.update({
        where: { id: checkout.id },
        data: { providerSessionId: created.sessionId, redirectUrl: created.redirectUrl },
      });
      return this.startedView(updated);
    } catch (error) {
      // The payment page could not be made: undo the hold at once.
      await this.close(checkout.id, 'FAILED', 'The payment page could not be started.').catch(() => undefined);
      if (error instanceof PaymentProviderError || error instanceof ServiceUnavailableException) {
        this.logger.error(`Could not start payment for ${checkout.reference}: ${(error as Error).message}`);
        throw new ServiceUnavailableException('We could not start the payment. Nothing was charged. Please try again in a moment.');
      }
      throw error;
    }
  }

  /** The locked, all-or-nothing part: hold the stock, save the checkout and take a use of the code. */
  private async createCheckout(dto: StartCheckoutDto, request: CartRequest, rules: Awaited<ReturnType<CartService['rules']>>, quote: CartQuote, address: ReturnType<CheckoutService['addressFor']>, cartHash: string, promoRule: PromoRule | null) {
    const productIds = request.items.map((item) => item.productId);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          await lockProducts(tx, productIds);
          // Price AGAIN from the locked rows: this is the number that will be charged.
          const locked = priceCart(await this.cart.loadProducts(productIds, tx), request, rules, promoRule);
          if (!locked.canCheckout) throw this.conflict('Some items in your cart changed while you were checking out.', locked);
          if (locked.totalCents !== quote.totalCents) throw this.conflict('A price changed while you were checking out. Please review your cart.', locked);

          try {
            await holdStock(tx, locked.lines.filter((line) => line.tracked));
          } catch (error) {
            if (error instanceof HoldFailedError) throw this.conflict('Someone else just bought the last of an item in your cart.', locked);
            throw error;
          }

          const created = await tx.shopCheckout.create({
            data: {
              reference: this.tokens.newReference(),
              provider: this.payments.name,
              cartHash,
              customerEmail: dto.email,
              customerFirstName: dto.firstName,
              customerLastName: dto.lastName,
              customerPhone: dto.phone ?? null,
              adultConfirmedAt: new Date(),
              marketingOptIn: dto.marketingOptIn ?? false,
              deliveryMethod: locked.delivery,
              shipLine1: address?.line1 ?? null,
              shipLine2: address?.line2 ?? null,
              shipCity: address?.city ?? null,
              shipState: address?.state ?? null,
              shipZip: address?.zip ?? null,
              shipCountry: 'US',
              subtotalCents: locked.subtotalCents,
              shippingCents: locked.shippingCents,
              taxCents: locked.taxCents,
              discountCents: locked.discountCents,
              promoCodeId: locked.promo && promoRule ? promoRule.id : null,
              promoCode: locked.promo && promoRule ? promoRule.code : null,
              shippingWaivedCents: locked.shippingWaivedCents,
              totalCents: locked.totalCents,
              currency: locked.currency,
              expiresAt: new Date(Date.now() + HOLD_MINUTES * MINUTE),
              items: {
                create: locked.lines.map((line, position) => ({
                  position,
                  productId: line.productId,
                  sku: line.sku,
                  name: line.name,
                  unitPriceCents: line.unitPriceCents,
                  quantity: line.quantity,
                  lineTotalCents: line.lineTotalCents,
                  held: line.tracked,
                })),
              },
            },
            include: { items: { orderBy: { position: 'asc' } } },
          });

          // Take a use of the code (the database refuses it if the code's limits would be broken).
          if (locked.promo && promoRule) {
            try {
              await takeRedemption(tx, { promoId: promoRule.id, checkoutId: created.id, email: dto.email, savedCents: locked.promo.savedCents });
            } catch (error) {
              throw promoRefusal(error) ?? error;
            }
          }
          return created;
        });
      } catch (error) {
        // A reference clash is astronomically unlikely, but retrying is free.
        if ((error as { code?: string }).code === 'P2002' && attempt < 2) continue;
        throw error;
      }
    }
    throw new ServiceUnavailableException('Please try again.');
  }

  // ------------------------------------------------------------------- status

  async status(reference: string, token: string) {
    const checkout = await this.findAuthorised(reference, token);
    const order = await this.prisma.shopOrder.findUnique({ where: { checkoutId: checkout.id }, select: { orderNumber: true } });

    return {
      reference: checkout.reference,
      status: statusLabel(checkout.status),
      orderNumber: order?.orderNumber ?? null,
      expiresAt: checkout.expiresAt,
      redirectUrl: checkout.status === 'OPEN' ? checkout.redirectUrl : null,
      canTryAgain: ['EXPIRED', 'CANCELLED', 'FAILED'].includes(checkout.status),
      lastFailure: checkout.lastFailure,
      delivery: checkout.deliveryMethod,
      items: checkout.items.map((item) => ({ productId: item.productId, name: item.name, quantity: item.quantity, unitPriceCents: item.unitPriceCents, lineTotalCents: item.lineTotalCents })),
      totals: {
        subtotalCents: checkout.subtotalCents,
        shippingCents: checkout.shippingCents,
        taxCents: checkout.taxCents,
        discountCents: checkout.discountCents,
        shippingWaivedCents: checkout.shippingWaivedCents,
        totalCents: checkout.totalCents,
        currency: checkout.currency,
      },
      promo: checkout.promoCode ? { code: checkout.promoCode, discountCents: checkout.discountCents, shippingWaivedCents: checkout.shippingWaivedCents } : null,
      // Her own details, so she can correct them and try again. Not shown once the order exists.
      saved:
        checkout.status === 'PAID'
          ? null
          : {
              email: checkout.customerEmail,
              firstName: checkout.customerFirstName,
              lastName: checkout.customerLastName,
              phone: checkout.customerPhone,
              marketingOptIn: checkout.marketingOptIn,
              address: checkout.shipLine1
                ? { line1: checkout.shipLine1, line2: checkout.shipLine2, city: checkout.shipCity, state: checkout.shipState, zip: checkout.shipZip, country: checkout.shipCountry }
                : null,
            },
    };
  }

  // ------------------------------------------------------------------- cancel

  async cancel(reference: string, token: string) {
    const checkout = await this.findAuthorised(reference, token);
    if (checkout.status !== ShopCheckoutStatus.OPEN) return this.status(reference, token);

    if (checkout.providerSessionId) {
      let result;
      try {
        result = await this.payments.expireCheckout(checkout.providerSessionId);
      } catch {
        throw new ServiceUnavailableException('We could not cancel right now. Please try again in a moment.');
      }
      if (result === 'ALREADY_PAID') {
        // She already paid: do not cancel. Create the order now instead of waiting for the message.
        await this.reconcile(checkout.id).catch((error: Error) => this.logger.error(`Reconcile after cancel failed: ${error.message}`));
        return this.status(reference, token);
      }
    }
    await this.close(checkout.id, 'CANCELLED', null);
    return this.status(reference, token);
  }

  // ------------------------------------------------------------------- expiry

  /** Closes one checkout that is still OPEN, puts its stock back and gives back its use of a promo code. Returns false if it was no longer OPEN. */
  async close(checkoutId: string, to: 'EXPIRED' | 'CANCELLED' | 'FAILED', reason: string | null): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "shop_checkouts" WHERE "id" = ${checkoutId}::uuid FOR UPDATE`);
      const changed = await tx.shopCheckout.updateMany({
        where: { id: checkoutId, status: ShopCheckoutStatus.OPEN },
        data: { status: to, ...(reason ? { lastFailure: reason.slice(0, 200) } : {}) },
      });
      if (changed.count === 0) return false;
      await releaseHolds(tx, checkoutId);
      await releaseRedemption(tx, checkoutId);
      return true;
    });
  }

  /**
   * Looks at one unfinished checkout and settles it: if the provider says it was paid, the order is created
   * (this repairs a lost message); if the page expired, the stock goes back.
   */
  async reconcile(checkoutId: string): Promise<'PAID' | 'EXPIRED' | 'OPEN' | 'GONE'> {
    const checkout = await this.prisma.shopCheckout.findUnique({ where: { id: checkoutId }, select: { id: true, status: true, providerSessionId: true, expiresAt: true } });
    if (!checkout || checkout.status !== ShopCheckoutStatus.OPEN) return 'GONE';

    if (!checkout.providerSessionId) {
      await this.close(checkout.id, 'EXPIRED', 'The payment page was never created.');
      return 'EXPIRED';
    }

    const state = await this.payments.retrieveCheckout(checkout.providerSessionId);
    if (state.status === 'PAID') {
      await this.orders.settlePaid({ provider: this.payments.name, state, source: 'reconcile' });
      return 'PAID';
    }
    const overdue = checkout.expiresAt.getTime() < Date.now() - EXPIRY_GRACE_MINUTES * MINUTE;
    if (state.status === 'EXPIRED' || overdue) {
      if (state.status !== 'EXPIRED') await this.payments.expireCheckout(checkout.providerSessionId).catch(() => undefined);
      await this.close(checkout.id, 'EXPIRED', null);
      return 'EXPIRED';
    }
    return 'OPEN';
  }

  /** The scheduled job: settles every checkout that is past its time. Returns how many were handled. */
  async expireStale(limit = 100): Promise<{ checked: number; expired: number; paid: number; errors: number }> {
    const cutoff = new Date(Date.now() - EXPIRY_GRACE_MINUTES * MINUTE);
    const stale = await this.prisma.shopCheckout.findMany({
      where: { status: ShopCheckoutStatus.OPEN, expiresAt: { lt: cutoff } },
      orderBy: { expiresAt: 'asc' },
      take: limit,
      select: { id: true },
    });

    const result = { checked: stale.length, expired: 0, paid: 0, errors: 0 };
    for (const item of stale) {
      try {
        const outcome = await this.reconcile(item.id);
        if (outcome === 'EXPIRED') result.expired += 1;
        if (outcome === 'PAID') result.paid += 1;
      } catch (error) {
        result.errors += 1;
        this.logger.error(`Could not settle checkout ${item.id}: ${(error as Error).message}`);
      }
    }
    return result;
  }

  /** Before stock is wanted: settle overdue checkouts that hold some of these products. */
  private async releaseExpiredFor(productIds: string[]): Promise<void> {
    const cutoff = new Date(Date.now() - EXPIRY_GRACE_MINUTES * MINUTE);
    const stale = await this.prisma.shopCheckout.findMany({
      where: { status: ShopCheckoutStatus.OPEN, expiresAt: { lt: cutoff }, items: { some: { productId: { in: productIds }, held: true } } },
      take: 10,
      select: { id: true },
    });
    for (const item of stale) await this.reconcile(item.id).catch((error: Error) => this.logger.error(`Lazy release failed: ${error.message}`));
  }

  // ------------------------------------------------------------------ helpers

  private async findAuthorised(reference: string, token: string) {
    if (!this.tokens.verify(reference, token)) throw new NotFoundException('Checkout not found.');
    const checkout = await this.prisma.shopCheckout.findUnique({ where: { reference }, include: { items: { orderBy: { position: 'asc' } } } });
    if (!checkout) throw new NotFoundException('Checkout not found.');
    return checkout;
  }

  private addressFor(delivery: ShopDeliveryMethod, dto: StartCheckoutDto) {
    if (delivery !== ShopDeliveryMethod.SHIP) return null; // collecting or a sponsorship: no address is kept
    if (!dto.address) throw new BadRequestException('A delivery address is needed.');
    return { line1: dto.address.line1, line2: dto.address.line2 ?? null, city: dto.address.city, state: dto.address.state, zip: dto.address.zip };
  }

  private checkTexts(dto: StartCheckoutDto): void {
    const fields: [string, string | undefined][] = [
      ['First name', dto.firstName],
      ['Last name', dto.lastName],
      ['Address line 1', dto.address?.line1],
      ['Address line 2', dto.address?.line2],
      ['City', dto.address?.city],
    ];
    for (const [label, value] of fields) {
      const problem = value ? typedTextProblem(label, value, false) : null;
      if (problem) throw new BadRequestException(problem);
    }
  }

  private conflict(message: string, quote: CartQuote): ConflictException {
    return new ConflictException({ message, issues: quote.issues, error: 'Conflict', statusCode: 409 });
  }

  private returnUrl(path: string, key: string, reference: string): string {
    const base = this.config.get('APP_URL', { infer: true }).replace(/\/+$/, '');
    return `${base}${path}?${key}=${encodeURIComponent(reference)}&t=${encodeURIComponent(this.tokens.create(reference))}`;
  }

  private startedView(checkout: { reference: string; redirectUrl: string | null; expiresAt: Date; totalCents: number; currency: string }) {
    return {
      reference: checkout.reference,
      redirectUrl: checkout.redirectUrl,
      expiresAt: checkout.expiresAt,
      statusToken: this.tokens.create(checkout.reference),
      totalCents: checkout.totalCents,
      currency: checkout.currency,
    };
  }
}