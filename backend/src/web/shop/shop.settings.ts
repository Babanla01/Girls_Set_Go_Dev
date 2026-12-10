/**
 * shop.settings.ts
 * ---------------------------------------------------------------------------
 * What an admin can change about the shop (PATCH /api/v1/admin/settings, group "shop").
 * MONEY SETTINGS ARE WHOLE CENTS: 695 means $6.95.
 *
 *   shop.enabled                the whole shop is invisible to visitors until this is on
 *   shop.shipping_flat_cents    the shipping price (US only)
 *   shop.free_shipping_over_cents  orders at or above this pay no shipping (empty = never free)
 *   shop.dispatch_days_*        "ships in N-M business days"
 *   shop.collect_*              handing orders over at an event instead of posting
 *   shop.low_stock_default      "Low stock" is shown at or below this many units
 *   shop.whatsapp_*             the chat button on the shop pages
 *   shop.*_text                 the safety, shipping and returns wording
 */
import { z } from 'zod';

import { defineSetting } from '../../platform/settings/settings.registry';

const GROUP = 'shop';
const cents = (max: number) => z.number().int().min(0).max(max);

export const SHOP_SETTING_DEFINITIONS = [
  defineSetting<boolean>({
    key: 'shop.enabled',
    group: GROUP,
    label: 'The shop is open',
    description: 'Until this is on, visitors cannot see any product, and nothing can be bought.',
    schema: z.boolean(),
    defaultValue: false,
    isPublic: true,
  }),
  defineSetting<number>({
    key: 'shop.shipping_flat_cents',
    group: GROUP,
    label: 'Shipping price (in cents, e.g. 695 = $6.95)',
    schema: cents(100_000),
    defaultValue: 695,
    isPublic: true,
  }),
  defineSetting<number | null>({
    key: 'shop.free_shipping_over_cents',
    group: GROUP,
    label: 'Free shipping from (in cents, e.g. 7500 = $75). Empty = never free.',
    schema: z.number().int().min(1).max(10_000_000).nullable(),
    defaultValue: 7500,
    isPublic: true,
  }),
  defineSetting<number>({
    key: 'shop.dispatch_days_min',
    group: GROUP,
    label: 'Ships within (fewest business days)',
    schema: z.number().int().min(0).max(30),
    defaultValue: 2,
    isPublic: true,
  }),
  defineSetting<number>({
    key: 'shop.dispatch_days_max',
    group: GROUP,
    label: 'Ships within (most business days)',
    schema: z.number().int().min(0).max(30),
    defaultValue: 3,
    isPublic: true,
  }),
  defineSetting<boolean>({
    key: 'shop.collect_enabled',
    group: GROUP,
    label: 'Allow collecting an order at an event',
    schema: z.boolean(),
    defaultValue: false,
    isPublic: true,
  }),
  defineSetting<string>({
    key: 'shop.collect_label',
    group: GROUP,
    label: 'Collection option wording',
    schema: z.string().trim().min(3).max(120),
    defaultValue: 'Collect at a Girls Set Go event (Chicagoland)',
    isPublic: true,
  }),
  defineSetting<boolean>({
    key: 'shop.ship_outside_us',
    group: GROUP,
    label: 'Ship outside the United States',
    description: 'Off = United States addresses only.',
    schema: z.boolean(),
    defaultValue: false,
    isPublic: true,
  }),
  defineSetting<number>({
    key: 'shop.low_stock_default',
    group: GROUP,
    label: 'Show "low stock" at or below',
    schema: z.number().int().min(0).max(1000),
    defaultValue: 3,
    isPublic: true,
  }),
  defineSetting<boolean>({
    key: 'shop.whatsapp_enabled',
    group: GROUP,
    label: 'Show the WhatsApp chat button',
    schema: z.boolean(),
    defaultValue: false,
    isPublic: true,
  }),
  defineSetting<string | null>({
    key: 'shop.whatsapp_number',
    group: GROUP,
    label: 'WhatsApp number (digits, with country code, e.g. 13125550100)',
    schema: z.string().trim().regex(/^\+?[0-9]{8,15}$/, 'Use digits only, with the country code.').nullable(),
    defaultValue: null,
    isPublic: true,
  }),
  defineSetting<string>({
    key: 'shop.whatsapp_message',
    group: GROUP,
    label: 'First message of the chat',
    schema: z.string().trim().min(3).max(200),
    defaultValue: 'Hi Girls Set Go! I have a question about the shop.',
    isPublic: true,
  }),
  defineSetting<string>({
    key: 'shop.whatsapp_reply_text',
    group: GROUP,
    label: 'Reply-time wording',
    schema: z.string().trim().max(120),
    defaultValue: 'We usually reply within a few hours.',
    isPublic: true,
  }),
  defineSetting<string>({
    key: 'shop.small_parts_text',
    group: GROUP,
    label: 'Small-parts warning wording',
    description: 'Shown on products marked with a small-parts warning. Please have this checked against the current US rules for your products.',
    schema: z.string().trim().min(3).max(300),
    defaultValue: 'WARNING: CHOKING HAZARD - Small parts. Not for children under 3 years.',
    isPublic: true,
  }),
  defineSetting<string>({
    key: 'shop.shipping_text',
    group: GROUP,
    label: 'Shipping information (shown on every product)',
    schema: z.string().trim().max(600),
    defaultValue: '',
    isPublic: true,
  }),
  defineSetting<string>({
    key: 'shop.returns_text',
    group: GROUP,
    label: 'Returns information (shown on every product)',
    schema: z.string().trim().max(600),
    defaultValue: '',
    isPublic: true,
  }),
];