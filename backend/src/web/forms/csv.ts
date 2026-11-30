/**
 * csv.ts
 * ---------------------------------------------------------------------------
 * Writing a spreadsheet file (CSV) safely.
 *
 * A cell that starts with = + - or @ can be run as a FORMULA by Excel or Google Sheets
 * ("CSV injection"). Since people type these cells on a public form, every such cell
 * is prefixed with an apostrophe, which makes the spreadsheet show it as plain text.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: unknown[][]): string {
  return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}