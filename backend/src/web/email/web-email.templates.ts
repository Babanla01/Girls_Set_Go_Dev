/**
 * web-email.templates.ts
 * ---------------------------------------------------------------------------
 * The emails of the WEBSITE side: form messages, the notify-me list.
 *
 *   form-submission-team     to the team inbox: "New Contact message from Ada"
 *   form-submission-copy     to the sender: a copy of what she sent + "we reply within 2 business days"
 *   notify-me-confirmation   "You're on the list" with an unsubscribe link
 *   applications-open        "Applications are now open" with an Apply button
 *   back-in-stock            "<product> is back in stock" with a link to it (sent once)
 *   order-confirmation       the receipt: order number, items, totals (with any promo code), how it will reach the customer
 *   order-refund             "We have refunded $X for order GSG-1042"
 *   order-shipped            "Your order has shipped" with the carrier, tracking number and a tracking link
 *
 * HOW IT FITS: the learning portal's email system (src/common/email/email.templates.ts) owns the
 * layout and the HTML escaping; it merges THESE builders into its own list (one line there). A
 * builder returns the words of the email; the layout turns them into HTML safely, so nothing here
 * needs to escape anything. A builder returns null when its facts are missing; that email is then
 * marked failed instead of being sent half-empty.
 *
 * This file imports nothing from the email system, on purpose (no circular imports); the shape
 * below matches its "content" shape.
 */
export interface WebEmailContent {
  subject: string;
  greeting: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer?: string;
}

type Payload = Record<string, unknown>;
type Builder = (payload: Payload) => WebEmailContent | null;

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
/** Whole cents to "$12.34" (words only; calculations never use this). */
const money = (cents: unknown): string => (typeof cents === 'number' && Number.isFinite(cents) ? usd.format(cents / 100) : '');

const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
/** One line only (for subjects and names). */
const line = (value: unknown, max = 160): string => text(value, max).replace(/\s+/g, ' ');
const url = (value: unknown): string | null => (typeof value === 'string' && /^https?:\/\/[^\s<>"'`\\]+$/i.test(value) ? value : null);

/** A message of several lines becomes paragraphs (a blank line starts a new one). */
const paragraphsOf = (value: unknown, max = 2000): string[] =>
  text(value, max)
    .split(/\n{2,}/)
    .map((part) => part.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean);

/** "Label: value" lines from [{ label, value }]. */
function fieldLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = (item ?? {}) as Payload;
      const label = line(record.label, 60);
      const answer = line(record.value, 300);
      return label && answer ? `${label}: ${answer}` : '';
    })
    .filter(Boolean);
}

export const WEB_EMAIL_BUILDERS: Record<string, Builder> = {
  'form-submission-team': (p) => {
    const formLabel = line(p.formLabel, 60);
    const senderName = line(p.senderName);
    const senderEmail = line(p.senderEmail, 254);
    if (!formLabel || !senderName || !senderEmail) return null;

    return {
      subject: `New ${formLabel} from ${senderName}`,
      greeting: 'Hello team,',
      paragraphs: [
        `${senderName} (${senderEmail}) sent a message through the website ${formLabel} form.`,
        ...fieldLines(p.fields),
        ...paragraphsOf(p.message),
      ],
      footer: `Reply directly to ${senderEmail}. The message is also saved in the admin area.`,
    };
  },

  'form-submission-copy': (p) => {
    const formLabel = line(p.formLabel, 60);
    if (!formLabel) return null;

    return {
      subject: `Your ${formLabel} to Girls Set Go`,
      greeting: line(p.firstName, 60) ? `Hello ${line(p.firstName, 60)},` : 'Hello,',
      paragraphs: [
        'Thank you for getting in touch with Girls Set Go. Here is a copy of what you sent us.',
        ...fieldLines(p.fields),
        ...paragraphsOf(p.message, 500),
      ],
      footer: 'We reply within 2 business days. If you did not send this message, you can ignore this email.',
    };
  },

  'notify-me-confirmation': (p) => {
    const unsubscribeUrl = url(p.unsubscribeUrl);
    if (!unsubscribeUrl) return null;

    return {
      subject: "You're on the Girls Set Go list",
      greeting: 'Hello,',
      paragraphs: ['Thank you for your interest in Girls Set Go.', "We will email you as soon as applications open. We won't send you anything else."],
      footer: `You can unsubscribe at any time: ${unsubscribeUrl}`,
    };
  },

  'applications-open': (p) => {
    const applyUrl = url(p.applyUrl);
    const unsubscribeUrl = url(p.unsubscribeUrl);
    if (!applyUrl || !unsubscribeUrl) return null;

    const start = line(p.nextCohortStart, 40);
    return {
      subject: 'Applications for Girls Set Go are now open',
      greeting: 'Hello,',
      paragraphs: ['Good news: applications for Girls Set Go are now open.', ...(start ? [`The next cohort starts on ${start}.`] : [])],
      action: { label: 'Apply now', url: applyUrl },
      footer: `You asked us to tell you when applications open. Unsubscribe any time: ${unsubscribeUrl}`,
    };
  },

  'order-confirmation': (p) => {
    const orderNumber = line(p.orderNumber, 20);
    const total = money(p.totalCents);
    if (!orderNumber || !total || !Array.isArray(p.items) || p.items.length === 0) return null;

    const items = p.items
      .map((item) => {
        const row = (item ?? {}) as Payload;
        const quantity = typeof row.quantity === 'number' ? row.quantity : 1;
        return `${quantity} x ${line(row.name, 120)}: ${money(row.lineTotalCents)}`;
      })
      .filter((entry) => !entry.endsWith(': '));

    const delivery =
      p.delivery === 'SHIP'
        ? 'We will post your order and email you when it ships, usually within 2 to 3 business days.'
        : p.delivery === 'COLLECT'
          ? `You chose: ${line(p.collectLabel, 120) || 'collection at an event'}. We will be in touch with the details.`
          : 'Thank you for your support. Nothing needs to be posted for this order.';

    const promoCode = line(p.promoCode, 30);
    const totals = [`Subtotal: ${money(p.subtotalCents)}`];
    if (typeof p.discountCents === 'number' && p.discountCents > 0) totals.push(`Discount${promoCode ? ` (${promoCode})` : ''}: -${money(p.discountCents)}`);
    if (typeof p.shippingCents === 'number' && p.shippingCents > 0) totals.push(`Shipping: ${money(p.shippingCents)}`);
    else if (typeof p.shippingWaivedCents === 'number' && p.shippingWaivedCents > 0) totals.push(`Shipping: free${promoCode ? ` with ${promoCode}` : ''}`);
    if (typeof p.taxCents === 'number' && p.taxCents > 0) totals.push(`Tax: ${money(p.taxCents)}`);
    totals.push(`Total paid: ${total}`);

    return {
      subject: `Your Girls Set Go order ${orderNumber}`,
      greeting: line(p.firstName, 60) ? `Hello ${line(p.firstName, 60)},` : 'Hello,',
      paragraphs: [`Thank you for your order. Your order number is ${orderNumber}.`, ...items, ...totals, delivery],
      footer: 'Please keep this email as your receipt.',
    };
  },

  'order-shipped': (p) => {
    const orderNumber = line(p.orderNumber, 20);
    const carrier = line(p.carrier, 40);
    const trackingNumber = line(p.trackingNumber, 40);
    if (!orderNumber || !carrier || !trackingNumber) return null;

    const trackUrl = url(p.trackingUrl);
    return {
      subject: `Your Girls Set Go order ${orderNumber} has shipped`,
      greeting: line(p.firstName, 60) ? `Hello ${line(p.firstName, 60)},` : 'Hello,',
      paragraphs: [`Good news: your order ${orderNumber} is on its way.`, `Carrier: ${carrier}`, `Tracking number: ${trackingNumber}`, 'Delivery usually takes a few days, depending on the carrier.'],
      ...(trackUrl ? { action: { label: 'Track your package', url: trackUrl } } : {}),
      footer: 'If anything looks wrong when it arrives, just reply to this email.',
    };
  },

  'order-refund': (p) => {
    const orderNumber = line(p.orderNumber, 20);
    const amount = money(p.amountCents);
    if (!orderNumber || !amount) return null;

    return {
      subject: `Your refund for order ${orderNumber}`,
      greeting: line(p.firstName, 60) ? `Hello ${line(p.firstName, 60)},` : 'Hello,',
      paragraphs: [`We have refunded ${amount} for order ${orderNumber}.`, 'It can take 5 to 10 business days to appear on your statement, depending on your bank.'],
      footer: 'If you have any questions, just reply to this email.',
    };
  },

  'back-in-stock': (p) => {
    const productName = line(p.productName, 120);
    const productUrl = url(p.productUrl);
    if (!productName || !productUrl) return null;

    return {
      subject: `${productName} is back in stock`,
      greeting: 'Hello,',
      paragraphs: [`Good news: ${productName} is back in stock at the Girls Set Go shop.`, 'Stock can go quickly, so we wanted you to hear first.'],
      action: { label: 'See it in the shop', url: productUrl },
      footer: 'You asked us to tell you when this was back. This is the only email we will send about it.',
    };
  },
};