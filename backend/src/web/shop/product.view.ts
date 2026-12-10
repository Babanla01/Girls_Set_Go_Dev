/**
 * product.view.ts
 * ---------------------------------------------------------------------------
 * What a product looks like: the card on the shop page, the full product page, and the admin views.
 * All money is WHOLE CENTS (the website formats it).
 *
 * Stock shown to the public is deliberately coarse: IN_STOCK, LOW_STOCK (with the exact number left,
 * only because it is low) or SOLD_OUT. Exact stock levels never leave the admin area.
 */
import type { Prisma, ShopAgeGuidance, ShopSkillLevel } from '@prisma/client';

import { publicImageSelect, toPublicImage } from '../cms/media/media.view';
import { AGE_LABELS, SKILL_LABELS } from './shop.constants';

// ------------------------------------------------------------------- selects

const mainImage = { where: { position: 0 }, take: 1, select: { caption: true, asset: { select: publicImageSelect } } } as const;

/** What a card on the shop page needs. */
export const productCardSelect = {
  id: true,
  slug: true,
  name: true,
  shortDescription: true,
  kind: true,
  priceCents: true,
  compareAtCents: true,
  labels: true,
  ageGuidance: true,
  skillLevel: true,
  linkedTrackId: true,
  showEnrolledNote: true,
  trackStock: true,
  stockAvailable: true,
  lowStockAt: true,
  category: { select: { name: true, slug: true } },
  images: mainImage,
} satisfies Prisma.ShopProductSelect;

/** What the full product page needs. */
export const productDetailSelect = {
  ...productCardSelect,
  description: true,
  boxContents: true,
  smallPartsWarning: true,
  safetyText: true,
  teachingNotes: true,
  shipsByPost: true,
  collectable: true,
  allowNotifyMe: true,
  images: { orderBy: { position: 'asc' as const }, select: { position: true, caption: true, asset: { select: publicImageSelect } } },
  relatedTo: {
    orderBy: { position: 'asc' as const },
    select: { related: { select: { ...productCardSelect, status: true } } },
  },
} satisfies Prisma.ShopProductSelect;

/** What the admin list needs. */
export const adminListSelect = {
  id: true,
  slug: true,
  sku: true,
  name: true,
  kind: true,
  status: true,
  priceCents: true,
  compareAtCents: true,
  trackStock: true,
  stockOnHand: true,
  stockReserved: true,
  stockAvailable: true,
  lowStockAt: true,
  isFeatured: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  images: mainImage,
  _count: { select: { images: true } },
} satisfies Prisma.ShopProductSelect;

/** Everything about a product, for the admin editor. */
export const adminDetailSelect = {
  id: true,
  slug: true,
  sku: true,
  name: true,
  shortDescription: true,
  description: true,
  kind: true,
  status: true,
  categoryId: true,
  linkedTrackId: true,
  labels: true,
  ageGuidance: true,
  skillLevel: true,
  showEnrolledNote: true,
  priceCents: true,
  compareAtCents: true,
  stripeTaxCode: true,
  shipsByPost: true,
  collectable: true,
  weightGrams: true,
  trackStock: true,
  stockOnHand: true,
  stockReserved: true,
  stockAvailable: true,
  lowStockAt: true,
  allowNotifyMe: true,
  boxContents: true,
  smallPartsWarning: true,
  safetyText: true,
  teachingNotes: true,
  isFeatured: true,
  displayOrder: true,
  revision: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  images: { orderBy: { position: 'asc' as const }, select: { position: true, caption: true, assetId: true, asset: { select: { id: true, folder: true, ...publicImageSelect } } } },
  relatedTo: { orderBy: { position: 'asc' as const }, select: { relatedId: true, related: { select: { id: true, name: true, sku: true, status: true } } } },
} satisfies Prisma.ShopProductSelect;

type CardRow = Prisma.ShopProductGetPayload<{ select: typeof productCardSelect }>;
type DetailRow = Prisma.ShopProductGetPayload<{ select: typeof productDetailSelect }>;
type AdminListRow = Prisma.ShopProductGetPayload<{ select: typeof adminListSelect }>;
type AdminDetailRow = Prisma.ShopProductGetPayload<{ select: typeof adminDetailSelect }>;

// --------------------------------------------------------------------- stock

export type StockState = 'IN_STOCK' | 'LOW_STOCK' | 'SOLD_OUT';

interface StockFacts {
  trackStock: boolean;
  stockAvailable: number;
  lowStockAt: number | null;
}

/** IN_STOCK / LOW_STOCK / SOLD_OUT. A product that does not track stock (a sponsorship) is always IN_STOCK. */
export function stockStateOf(product: StockFacts, shopLowDefault: number): StockState {
  if (!product.trackStock) return 'IN_STOCK';
  if (product.stockAvailable <= 0) return 'SOLD_OUT';
  return product.stockAvailable <= (product.lowStockAt ?? shopLowDefault) ? 'LOW_STOCK' : 'IN_STOCK';
}

const publicStock = (product: StockFacts, shopLowDefault: number) => {
  const state = stockStateOf(product, shopLowDefault);
  return { state, ...(state === 'LOW_STOCK' ? { remaining: product.stockAvailable } : {}) };
};

// -------------------------------------------------------------------- public

const savingsPercent = (priceCents: number, compareAtCents: number | null): number | null =>
  compareAtCents && compareAtCents > priceCents ? Math.round(((compareAtCents - priceCents) / compareAtCents) * 100) : null;

export function toProductCard(row: CardRow, trackName: string | null, shopLowDefault: number) {
  const main = row.images[0]?.asset;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    shortDescription: row.shortDescription,
    kind: row.kind,
    price: { cents: row.priceCents, compareAtCents: row.compareAtCents, savingsPercent: savingsPercent(row.priceCents, row.compareAtCents) },
    image: main ? toPublicImage(main) : null,
    category: row.category,
    labels: row.labels,
    age: row.ageGuidance ? { key: row.ageGuidance, label: AGE_LABELS[row.ageGuidance as ShopAgeGuidance] } : null,
    skill: row.skillLevel ? { key: row.skillLevel, label: SKILL_LABELS[row.skillLevel as ShopSkillLevel] } : null,
    track: row.linkedTrackId && trackName ? { id: row.linkedTrackId, name: trackName } : null,
    enrolledNote: row.showEnrolledNote ? 'Free for enrolled learners' : null,
    stock: publicStock(row, shopLowDefault),
  };
}

export function toProductDetail(
  row: DetailRow,
  context: { trackName: string | null; trackNames: Map<string, string>; settings: Record<string, unknown> },
) {
  const low = context.settings['shop.low_stock_default'] as number;
  const stock = publicStock(row, low);
  const card = toProductCard(row, context.trackName, low);

  return {
    ...card,
    description: row.description,
    gallery: row.images.map((image) => ({ ...toPublicImage(image.asset), caption: image.caption || null })),
    boxContents: row.boxContents,
    safety: {
      smallParts: row.smallPartsWarning ? (context.settings['shop.small_parts_text'] as string) : null,
      notes: row.safetyText || null,
    },
    teachingNotes: row.teachingNotes || null,
    fulfilment: {
      ships: row.shipsByPost,
      collectable: row.collectable && (context.settings['shop.collect_enabled'] as boolean),
      dispatch: row.shipsByPost
        ? { minDays: context.settings['shop.dispatch_days_min'] as number, maxDays: context.settings['shop.dispatch_days_max'] as number }
        : null,
    },
    shippingInfo: (context.settings['shop.shipping_text'] as string) || null,
    returnsInfo: (context.settings['shop.returns_text'] as string) || null,
    canNotifyWhenBack: row.allowNotifyMe && stock.state === 'SOLD_OUT',
    related: row.relatedTo
      .filter((link) => link.related.status === 'ACTIVE')
      .map((link) => toProductCard(link.related, link.related.linkedTrackId ? (context.trackNames.get(link.related.linkedTrackId) ?? null) : null, low)),
  };
}

// --------------------------------------------------------------------- admin

/** What is still missing before a product may go on sale (an empty list means it is ready). */
export function productProblems(product: {
  name: string;
  shortDescription: string;
  priceCents: number;
  kind: string;
  shipsByPost: boolean;
  collectable: boolean;
  imageCount: number;
}): string[] {
  const problems: string[] = [];
  if (!product.name.trim()) problems.push('A name is needed.');
  if (!product.shortDescription.trim()) problems.push('A short description is needed.');
  if (product.priceCents < 50) problems.push('The price must be at least $0.50.');
  if (product.imageCount === 0) problems.push('Add at least one picture (the first one is the main photo).');
  if (product.kind !== 'SPONSOR' && !product.shipsByPost && !product.collectable) {
    problems.push('Choose how it reaches the customer: posted, collected at an event, or both.');
  }
  return problems;
}

export function toAdminListItem(row: AdminListRow, shopLowDefault: number) {
  const main = row.images[0]?.asset;
  return {
    id: row.id,
    slug: row.slug,
    sku: row.sku,
    name: row.name,
    kind: row.kind,
    status: row.status,
    price: { cents: row.priceCents, compareAtCents: row.compareAtCents },
    category: row.category,
    image: main ? toPublicImage(main) : null,
    isFeatured: row.isFeatured,
    stock: {
      tracked: row.trackStock,
      onHand: row.stockOnHand,
      reserved: row.stockReserved,
      available: row.stockAvailable,
      state: stockStateOf(row, shopLowDefault),
    },
    updatedAt: row.updatedAt,
  };
}

export function toAdminDetail(row: AdminDetailRow, shopLowDefault: number) {
  const problems = productProblems({ ...row, imageCount: row.images.length });
  return {
    id: row.id,
    slug: row.slug,
    sku: row.sku,
    name: row.name,
    shortDescription: row.shortDescription,
    description: row.description,
    kind: row.kind,
    status: row.status,
    revision: row.revision,
    category: row.category,
    linkedTrackId: row.linkedTrackId,
    labels: row.labels,
    ageGuidance: row.ageGuidance,
    skillLevel: row.skillLevel,
    showEnrolledNote: row.showEnrolledNote,
    price: { cents: row.priceCents, compareAtCents: row.compareAtCents, stripeTaxCode: row.stripeTaxCode },
    fulfilment: { shipsByPost: row.shipsByPost, collectable: row.collectable, weightGrams: row.weightGrams },
    stock: {
      tracked: row.trackStock,
      onHand: row.stockOnHand,
      reserved: row.stockReserved,
      available: row.stockAvailable,
      lowStockAt: row.lowStockAt,
      state: stockStateOf(row, shopLowDefault),
    },
    allowNotifyMe: row.allowNotifyMe,
    boxContents: row.boxContents,
    safety: { smallPartsWarning: row.smallPartsWarning, notes: row.safetyText },
    teachingNotes: row.teachingNotes,
    isFeatured: row.isFeatured,
    displayOrder: row.displayOrder,
    images: row.images.map((image) => ({ position: image.position, caption: image.caption, assetId: image.assetId, ...toPublicImage(image.asset) })),
    related: row.relatedTo.map((link) => ({ id: link.related.id, name: link.related.name, sku: link.related.sku, status: link.related.status })),
    publishedAt: row.publishedAt,
    completeness: { canGoOnSale: problems.length === 0, problems },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}