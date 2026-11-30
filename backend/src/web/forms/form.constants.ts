/**
 * form.constants.ts
 * ---------------------------------------------------------------------------
 * Numbers and small helpers behind the public forms.
 */
/** The website pages the emails link to. Adjust to your website's real addresses. */
export const APPLY_PATH = '/apply';
export const UNSUBSCRIBE_PATH = '/unsubscribe';

/** At most this many submissions per sender address per hour; the rest are quietly ignored. */
export const MAX_SUBMISSIONS_PER_EMAIL_PER_HOUR = 3;
/** The same message sent twice within this time is treated as a double click. */
export const DUPLICATE_WINDOW_MINUTES = 10;

/** The extra answer offered next to the tracks on the notify-me form. */
export const NOT_SURE_YET = 'Not sure yet';

/** Public forms accept this many requests per visitor address per hour (a stricter limit than the rest of the API). */
export const FORM_RATE_LIMIT = { limit: 8, ttl: 60 * 60 * 1000 };

export const REPLY_TIME_TEXT = '2 business days';

const HTML_START = /<\s*[a-zA-Z/!?]/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/; // tabs and new lines are fine

/** A plain-English problem with a typed value (HTML, hidden characters), or null. */
export function typedTextProblem(label: string, value: string, multiline: boolean): string | null {
  if (CONTROL_CHARS.test(value)) return `${label} contains hidden characters. Please retype it.`;
  if (!multiline && /[\r\n]/.test(value)) return `${label} must be a single line.`;
  if (HTML_START.test(value)) return `${label} must be plain text: please remove anything that looks like HTML.`;
  return null;
}