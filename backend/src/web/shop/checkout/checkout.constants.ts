/**
 * checkout.constants.ts
 * ---------------------------------------------------------------------------
 * Limits and fixed words of the cart and checkout. MONEY IS WHOLE CENTS.
 */
/** The 50 states and the District of Columbia (the shop delivers within the United States). */
export const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
  'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
] as const;

export const MAX_QTY_PER_LINE = 20;
export const MAX_CART_LINES = 30;
export const MAX_CART_UNITS = 50;

/**
 * How long stock is held for someone who is paying. Payment pages cannot be shorter than 30 minutes, so the hold
 * is 32: it always outlasts the page by a little.
 */
export const HOLD_MINUTES = 32;
/** A checkout is only released this long after it expired (clock differences, late messages). */
export const EXPIRY_GRACE_MINUTES = 2;
/** One address can have at most this many unfinished checkouts (stops stock being locked up by one person). */
export const MAX_OPEN_CHECKOUTS_PER_EMAIL = 2;

/** Where the customer lands after paying, and where she goes back to if she cancels (website pages). Adjust. */
export const CHECKOUT_RETURN_PATH = '/shop/checkout/complete';
export const CHECKOUT_CANCEL_PATH = '/shop/checkout';

/** Visitors may start this many checkouts an hour (stricter than the rest of the API). */
export const START_CHECKOUT_RATE_LIMIT = { limit: 10, ttl: 60 * 60 * 1000 };
export const CART_RATE_LIMIT = { limit: 120, ttl: 60 * 1000 };
export const STATUS_RATE_LIMIT = { limit: 90, ttl: 60 * 1000 };
/** Trying a promo code is limited more tightly than ordinary cart updates, so codes cannot be guessed cheaply. */
export const PROMO_RATE_LIMIT = { limit: 20, ttl: 60 * 1000 };