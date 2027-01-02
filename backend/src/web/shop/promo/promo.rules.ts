/**
 * promo.rules.ts
 * ---------------------------------------------------------------------------
 * What a promo code does, as plain data the price calculation can use. MONEY IS WHOLE CENTS.
 *
 * Rules (kept in ONE place; cart.service.ts applies them):
 *   - a code takes ONE kind of discount: a percentage of the items it applies to, a fixed amount off those items,
 *     or no shipping charge;
 *   - it applies to the items of the cart that are physical (sponsor-a-kit is NEVER discounted), and - for a
 *     "restricted" code - only to the chosen products and categories;
 *   - the minimum order amount is measured on those same items, before the discount;
 *   - a percentage is rounded to the nearest cent; a fixed amount never exceeds the items it applies to;
 *   - the order can never be discounted below $0.50 (the least a card can be charged): a bigger discount is
 *     reduced to fit, and the customer is told;
 *   - free shipping judges "free over $75" on the items BEFORE the discount.
 */
export type PromoKind = 'PERCENT' | 'FIXED' | 'FREE_SHIPPING';

export interface PromoRule {
  id: string;
  code: string;
  kind: PromoKind;
  percentOff: number | null;
  amountOffCents: number | null;
  minSubtotalCents: number | null;
  /** When true the code applies only to the products and categories below. */
  restricted: boolean;
  productIds: ReadonlySet<string>;
  categoryIds: ReadonlySet<string>;
}

/** The least an order can come to after a discount (cards cannot be charged less). */
export const MIN_ORDER_CENTS = 50;

/** The code as a person types it: trimmed, upper case. */
export const normalisePromoCode = (value: string): string => value.trim().toUpperCase();
export const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,29}$/;

export const promoLabel = (rule: Pick<PromoRule, 'kind' | 'percentOff' | 'amountOffCents'>): string =>
  rule.kind === 'PERCENT' ? `${rule.percentOff}% off` : rule.kind === 'FIXED' ? `$${((rule.amountOffCents ?? 0) / 100).toFixed(2)} off` : 'Free shipping';