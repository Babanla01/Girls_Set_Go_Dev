/**
 * cart.service.ts
 * ---------------------------------------------------------------------------
 * Prices a cart. MONEY IS WHOLE CENTS. The website keeps the cart (product ids and quantities, in its own cookie);
 * the SERVER works out every price, the shipping and the total, from the database, every time. A price sent by a
 * browser is never trusted - there is no price in the request at all.
 *
 *   priceCart()  one pure function used BOTH for the quote the customer sees AND, again, inside the locked
 *                purchase: the amount shown is, by construction, the amount charged.
 *
 * Rules:
 *   - only ACTIVE products can be bought; a sold-out or short product is reported as an "issue" (the cart screen
 *     shows it) and the checkout refuses until it is fixed - quantities are never silently changed;
 *   - shipping: the flat price, free once the items reach the free-shipping amount; none for collection or for
 *     a cart with nothing physical (a sponsorship);
 *   - collecting at an event needs the shop setting on and every physical item marked collectable;
 *   - tax is 0 for now (the field is kept for later); a promo code may discount the items or waive the shipping
 *     (the rules are in promo/promo.rules.ts).
 */
import { Injectable } from '@nestjs/common';
import { Prisma, ShopDeliveryMethod, ShopProductKind, ShopProductStatus } from '@prisma/client';

import type { DbClient } from '../../../common/types/db-client';
import { SettingsService } from '../../../platform/settings/settings.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { publicImageSelect, toPublicImage } from '../../cms/media/media.view';
import { MIN_ORDER_CENTS, PromoRule, promoLabel } from '../promo/promo.rules';
import { PromoService } from '../promo/promo.service';
import { MAX_CART_LINES, MAX_CART_UNITS, MAX_QTY_PER_LINE } from './checkout.constants';

export interface CartRequest {
  items: { productId: string; quantity: number }[];
  /** Only meaningful when the cart has something physical. Default SHIP. */
  delivery?: 'SHIP' | 'COLLECT';
}

export const cartProductSelect = {
  id: true,
  slug: true,
  sku: true,
  name: true,
  kind: true,
  status: true,
  priceCents: true,
  categoryId: true,
  trackStock: true,
  stockAvailable: true,
  shipsByPost: true,
  collectable: true,
  images: { where: { position: 0 }, take: 1, select: { asset: { select: publicImageSelect } } },
} satisfies Prisma.ShopProductSelect;

export type CartProduct = Prisma.ShopProductGetPayload<{ select: typeof cartProductSelect }>;

export interface ShopRules {
  flatShippingCents: number;
  freeOverCents: number | null;
  collectEnabled: boolean;
}

export type CartIssueCode =
  | 'UNAVAILABLE' | 'SOLD_OUT' | 'INSUFFICIENT_STOCK' | 'NOT_SHIPPABLE' | 'NOT_COLLECTABLE' | 'COLLECT_UNAVAILABLE' | 'TOO_MANY'
  | 'PROMO_INVALID' | 'PROMO_NOT_APPLICABLE' | 'PROMO_MINIMUM';

export interface CartIssue {
  code: CartIssueCode;
  message: string;
  productId?: string;
  available?: number;
}

export interface PricedLine {
  productId: string;
  slug: string;
  sku: string;
  name: string;
  kind: ShopProductKind;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  /** Stock is held for this line while the customer pays (false for a sponsorship). */
  tracked: boolean;
  image: ReturnType<typeof toPublicImage> | null;
  ok: boolean;
}

/** What a promo code did to this cart. */
export interface PromoOutcome {
  code: string;
  kind: PromoRule['kind'];
  label: string;
  discountCents: number;
  shippingWaivedCents: number;
  /** What the code saved in total (the discount, or the shipping it waived). */
  savedCents: number;
  /** The discount was reduced so the order stays at $0.50 or more. */
  capped: boolean;
}

export interface CartQuote {
  lines: PricedLine[];
  issues: CartIssue[];
  delivery: ShopDeliveryMethod;
  units: number;
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  discountCents: number;
  shippingWaivedCents: number;
  promo: PromoOutcome | null;
  totalCents: number;
  currency: 'USD';
  freeShipping: { thresholdCents: number | null; remainingCents: number | null };
  canCheckout: boolean;
}

/** Works out a cart from product rows. Pure: the same rows and request always give the same answer. */
export function priceCart(products: Map<string, CartProduct>, request: CartRequest, rules: ShopRules, promo: PromoRule | null = null): CartQuote {
  const issues: CartIssue[] = [];
  const lines: PricedLine[] = [];

  for (const item of request.items) {
    const product = products.get(item.productId);
    if (!product || product.status !== ShopProductStatus.ACTIVE) {
      issues.push({ code: 'UNAVAILABLE', productId: item.productId, message: 'This product is no longer available.' });
      continue;
    }

    let ok = true;
    if (product.trackStock) {
      if (product.stockAvailable <= 0) {
        issues.push({ code: 'SOLD_OUT', productId: product.id, message: `${product.name} is sold out.`, available: 0 });
        ok = false;
      } else if (item.quantity > product.stockAvailable) {
        issues.push({ code: 'INSUFFICIENT_STOCK', productId: product.id, message: `Only ${product.stockAvailable} of ${product.name} left.`, available: product.stockAvailable });
        ok = false;
      }
    }

    lines.push({
      productId: product.id,
      slug: product.slug,
      sku: product.sku,
      name: product.name,
      kind: product.kind,
      unitPriceCents: product.priceCents,
      quantity: item.quantity,
      lineTotalCents: product.priceCents * item.quantity,
      tracked: product.trackStock,
      image: product.images[0]?.asset ? toPublicImage(product.images[0].asset) : null,
      ok,
    });
  }

  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  if (units > MAX_CART_UNITS) issues.push({ code: 'TOO_MANY', message: `A single order can have at most ${MAX_CART_UNITS} items.` });

  // Delivery: nothing physical = nothing to deliver.
  const physical = lines.filter((line) => line.kind === ShopProductKind.PHYSICAL);
  const delivery: ShopDeliveryMethod = physical.length === 0 ? ShopDeliveryMethod.NONE : (request.delivery ?? ShopDeliveryMethod.SHIP);

  if (delivery === ShopDeliveryMethod.SHIP) {
    for (const line of physical) {
      if (!products.get(line.productId)?.shipsByPost) {
        issues.push({ code: 'NOT_SHIPPABLE', productId: line.productId, message: `${line.name} cannot be posted. Choose collection instead.` });
        line.ok = false;
      }
    }
  } else if (delivery === ShopDeliveryMethod.COLLECT) {
    if (!rules.collectEnabled) {
      issues.push({ code: 'COLLECT_UNAVAILABLE', message: 'Collecting an order at an event is not available right now.' });
    } else {
      for (const line of physical) {
        if (!products.get(line.productId)?.collectable) {
          issues.push({ code: 'NOT_COLLECTABLE', productId: line.productId, message: `${line.name} cannot be collected at an event.` });
          line.ok = false;
        }
      }
    }
  }

  const subtotalCents = lines.filter((line) => line.ok).reduce((sum, line) => sum + line.lineTotalCents, 0);
  const free = rules.freeOverCents !== null && subtotalCents >= rules.freeOverCents;
  const baseShippingCents = delivery === ShopDeliveryMethod.SHIP && subtotalCents > 0 && !free ? rules.flatShippingCents : 0;
  const taxCents = 0;
  let discountCents = 0;
  let shippingWaivedCents = 0;
  let promoOutcome: PromoOutcome | null = null;

  // ---- a promo code (worked out HERE, on the server; a browser only ever sends the code's text)
  if (promo) {
    const eligible = lines.filter(
      (line) =>
        line.ok &&
        line.kind === ShopProductKind.PHYSICAL && // sponsor-a-kit is never discounted
        (!promo.restricted || promo.productIds.has(line.productId) || promo.categoryIds.has(products.get(line.productId)?.categoryId ?? '')),
    );
    const eligibleCents = eligible.reduce((sum, line) => sum + line.lineTotalCents, 0);
    let capped = false;

    if (eligibleCents === 0) {
      issues.push({ code: 'PROMO_NOT_APPLICABLE', message: promo.restricted ? "This code doesn't apply to anything in your cart." : "This code doesn't apply to the items in your cart." });
    } else if (promo.minSubtotalCents !== null && eligibleCents < promo.minSubtotalCents) {
      issues.push({ code: 'PROMO_MINIMUM', message: `This code needs at least $${(promo.minSubtotalCents / 100).toFixed(2)} of qualifying items.` });
    } else if (promo.kind === 'FREE_SHIPPING') {
      if (delivery !== ShopDeliveryMethod.SHIP) issues.push({ code: 'PROMO_NOT_APPLICABLE', message: 'Free shipping applies to orders that are posted.' });
      else if (baseShippingCents === 0) issues.push({ code: 'PROMO_NOT_APPLICABLE', message: 'Your order already ships free.' });
      else shippingWaivedCents = baseShippingCents;
    } else {
      const wanted = promo.kind === 'PERCENT' ? Math.round((eligibleCents * (promo.percentOff ?? 0)) / 100) : Math.min(promo.amountOffCents ?? 0, eligibleCents);
      // Never below the least a card can be charged.
      discountCents = Math.min(wanted, Math.max(0, subtotalCents - MIN_ORDER_CENTS));
      capped = discountCents < wanted;
      if (discountCents <= 0) {
        discountCents = 0;
        issues.push({ code: 'PROMO_NOT_APPLICABLE', message: 'Your order is too small for this code.' });
      }
    }
    if (discountCents > 0 || shippingWaivedCents > 0) {
      promoOutcome = { code: promo.code, kind: promo.kind, label: promoLabel(promo), discountCents, shippingWaivedCents, savedCents: discountCents + shippingWaivedCents, capped };
    }
  }
  const shippingCents = baseShippingCents - shippingWaivedCents;

  return {
    lines,
    issues,
    delivery,
    units,
    subtotalCents,
    shippingCents,
    taxCents,
    discountCents,
    shippingWaivedCents,
    promo: promoOutcome,
    totalCents: subtotalCents + shippingCents + taxCents - discountCents,
    currency: 'USD',
    freeShipping: {
      thresholdCents: rules.freeOverCents,
      remainingCents:
        delivery === ShopDeliveryMethod.SHIP && rules.freeOverCents !== null && shippingCents > 0 ? Math.max(0, rules.freeOverCents - subtotalCents) : null,
    },
    canCheckout: issues.length === 0 && lines.length > 0 && subtotalCents >= 50,
  };
}

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly promos: PromoService,
  ) {}

  async rules(): Promise<ShopRules> {
    const s = await this.settings.getGroup('shop');
    return {
      flatShippingCents: s['shop.shipping_flat_cents'] as number,
      freeOverCents: s['shop.free_shipping_over_cents'] as number | null,
      collectEnabled: s['shop.collect_enabled'] as boolean,
    };
  }

  /** Reads the products of a cart from the database. */
  async loadProducts(ids: string[], db: DbClient = this.prisma): Promise<Map<string, CartProduct>> {
    const rows = ids.length ? await db.shopProduct.findMany({ where: { id: { in: ids } }, select: cartProductSelect }) : [];
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** What the customer sees: the priced cart, with anything that needs fixing listed as an issue. */
  async quote(request: CartRequest, promoCode?: string | null) {
    const rules = await this.rules();
    const products = await this.loadProducts(request.items.map((item) => item.productId));

    let rule: PromoRule | null = null;
    let problem: { code: 'PROMO_INVALID'; message: string } | null = null;
    if (promoCode) {
      const resolved = await this.promos.resolve(promoCode);
      if ('rule' in resolved) rule = resolved.rule;
      else problem = resolved.issue;
    }
    const quote = priceCart(products, request, rules, rule);
    if (problem) {
      quote.issues.push(problem);
      quote.canCheckout = false;
    }
    return toQuoteView(quote);
  }
}

export const toQuoteView = (quote: CartQuote) => ({
  lines: quote.lines.map((line) => ({
    productId: line.productId,
    slug: line.slug,
    sku: line.sku,
    name: line.name,
    image: line.image,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
    lineTotalCents: line.lineTotalCents,
    ok: line.ok,
  })),
  issues: quote.issues,
  promo: quote.promo,
  delivery: quote.delivery,
  units: quote.units,
  totals: {
    subtotalCents: quote.subtotalCents,
    shippingCents: quote.shippingCents,
    taxCents: quote.taxCents,
    discountCents: quote.discountCents,
    shippingWaivedCents: quote.shippingWaivedCents,
    totalCents: quote.totalCents,
    currency: quote.currency,
    taxNote: 'Sales tax is not charged yet.',
  },
  freeShipping: quote.freeShipping,
  limits: { maxQuantityPerLine: MAX_QTY_PER_LINE, maxLines: MAX_CART_LINES, maxUnits: MAX_CART_UNITS },
  canCheckout: quote.canCheckout,
});