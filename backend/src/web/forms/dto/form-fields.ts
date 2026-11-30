/**
 * form-fields.ts - tiny helpers shared by the public form shapes.
 */
/** Trims text; leaves anything else alone. */
export const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Trims, and turns "" into "not given" (an empty optional box on a form arrives as ""). */
export const trimOrUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

/** Trims and lowercases an email address. */
export const emailText = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

/** Collapses runs of spaces inside a name ("Ada   Okoye" -> "Ada Okoye"). */
export const oneLine = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value);

export const PHONE_PATTERN = /^[+0-9 ()-]{6,30}$/;
export const PHONE_MESSAGE = 'Please enter a valid phone number (digits, spaces, + ( ) -).';