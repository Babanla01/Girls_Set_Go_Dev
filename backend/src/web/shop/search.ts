/**
 * search.ts
 * ---------------------------------------------------------------------------
 * Safe searching.
 *
 * In a "contains" search the characters % and _ are WILDCARDS (% = anything, _ = any one character).
 * The database layer does not escape them, so without this a visitor typing "%" would match every product.
 * escapeLike makes them ordinary characters.
 */
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');