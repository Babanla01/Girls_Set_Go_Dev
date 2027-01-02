/**
 * scan-messages.ts
 * ---------------------------------------------------------------------------
 * The sentences a person sees when an upload is refused by the virus scan, and a helper that
 * makes a file name safe to show. Pure functions.
 *
 * The virus's NAME is never shown to the person (it goes to the audit log only).
 */

/** A file name that is safe to put in a sentence: no control characters, at most 80 characters. */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '') return 'This file';
  return cleaned.length > 80 ? `${cleaned.slice(0, 79)}\u2026` : cleaned;
}

/** Shown (with a 422) when the scan finds a virus. */
export function infectedMessage(fileName: string): string {
  return `\u201c${safeFileName(fileName)}\u201d could not be accepted because it may contain a virus. Please check your device and send a clean copy.`;
}

/** Shown (with a 503) when the scanner cannot be reached and scanning is required. */
export const SCAN_UNAVAILABLE_MESSAGE =
  "We couldn't check your file for viruses right now, so it was not uploaded. Please try again in a few minutes.";

/** The lower-case extension of a file name (".pdf"), or "" - used in the audit entry instead of the name. */
export function extensionOf(name: string): string {
  const match = /\.[A-Za-z0-9]{1,10}$/.exec(name.trim());
  return match ? match[0].toLowerCase() : '';
}
