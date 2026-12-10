/**
 * shop.constants.ts
 * ---------------------------------------------------------------------------
 * Numbers, labels and small helpers behind the shop catalog.
 */
import { ShopAgeGuidance, ShopSkillLevel } from '@prisma/client';

/** The shop's address on the website, and where one product lives. Adjust to your website. */
export const SHOP_PATH = '/shop';
export const productPath = (slug: string) => `${SHOP_PATH}/${slug}`;

export const MAX_IMAGES = 6;
export const MAX_RELATED = 6;
export const MAX_LABELS = 5;
export const MAX_BOX_ITEMS = 20;
/** A product picture's shortest side, in pixels. */
export const PRODUCT_IMAGE_MIN_SIDE = 600;

/** Someone can wait for at most this many sold-out products at once (stops a flood of requests). */
export const MAX_PENDING_ALERTS_PER_EMAIL = 5;
/** At most this many "back in stock" emails are queued for one restock (the rest stay waiting). */
export const MAX_ALERTS_PER_RESTOCK = 1000;

export const AGE_LABELS: Record<ShopAgeGuidance, string> = {
  AGE_8_11: 'Ages 8–11',
  AGE_12_14: 'Ages 12–14',
  AGE_15_18: 'Ages 15–18',
  ADULTS: 'Adults',
};

export const SKILL_LABELS: Record<ShopSkillLevel, string> = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
};

export const SORTS = ['featured', 'price_asc', 'price_desc', 'newest', 'name'] as const;
export type ShopSort = (typeof SORTS)[number];

/** The website pages asked to refresh when the catalog changes. */
export const CATALOG_PAGES_TO_REFRESH = [SHOP_PATH];