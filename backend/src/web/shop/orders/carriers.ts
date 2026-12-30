/**
 * carriers.ts
 * ---------------------------------------------------------------------------
 * Carrier names and the "track your package" link for the four common US carriers.
 * Any other carrier name is accepted as typed (the customer just sees the number). A tracking number can only be
 * letters, digits and dashes (the database enforces it), so it is safe inside a link.
 */
const KNOWN: Record<string, { name: string; url: (number: string) => string }> = {
  usps: { name: 'USPS', url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}` },
  ups: { name: 'UPS', url: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}` },
  fedex: { name: 'FedEx', url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}` },
  dhl: { name: 'DHL', url: (n) => `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${encodeURIComponent(n)}` },
};

const keyOf = (carrier: string): string => carrier.toLowerCase().replace(/[^a-z]/g, '');

/** "ups", "Ups " -> "UPS"; "fed ex" -> "FedEx"; anything else stays as typed (extra spaces removed). */
export function normaliseCarrier(input: string): string {
  const cleaned = input.trim().replace(/\s+/g, ' ');
  return KNOWN[keyOf(cleaned)]?.name ?? cleaned;
}

/** The carrier's tracking page for this number, or null for a carrier we do not know. */
export function trackingUrl(carrier: string, trackingNumber: string): string | null {
  const known = KNOWN[keyOf(carrier)];
  return known && /^[A-Za-z0-9-]{6,40}$/.test(trackingNumber) ? known.url(trackingNumber) : null;
}