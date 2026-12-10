/**
 * escape-like.ts
 * ---------------------------------------------------------------------------
 * Safe text searching, for any "contains" search built from something a person typed.
 *
 * In a "contains" search the characters % and _ are WILDCARDS (% = anything, _ = any one character).
 * The database layer does NOT escape them, so without this a person typing "%" matches everything and
 * "r_b" also matches "rob". escapeLike makes them ordinary characters:
 *
 *     where: { title: { contains: escapeLike(query.search), mode: 'insensitive' } }
 *
 * Use it on every search box. (Do not use it on a value the code built itself, such as a slug.)
 */
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');