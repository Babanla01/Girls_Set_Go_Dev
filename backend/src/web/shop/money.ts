/**
 * money.ts - whole cents to a readable amount, for messages and emails. (Calculations never use this.)
 */
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export const formatCents = (cents: number): string => usd.format(cents / 100);