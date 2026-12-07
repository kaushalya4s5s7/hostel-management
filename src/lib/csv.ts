/*
 * CSV for the organisation export (spec subscriptions-part-2, ADR-016): RFC 4180, UTF-8 with a
 * byte-order mark so Excel opens it, and a guard against formula injection. Pure: no I/O.
 * (Papa Parse stays for parsing imports; encoding a row is a few lines.)
 */

/** The UTF-8 byte-order mark, written once at the start of each file. */
export const CSV_BOM = "﻿";

/** A cell starting with one of these is read as a formula by spreadsheets. */
const FORMULA_LEAD = /^[=+\-@\t\r]/;
/** A negative amount (a bigint column arrives as text) is a number, not a formula. */
const NEGATIVE_NUMBER = /^-\d+(\.\d+)?$/;

/**
 * One cell as text: null and undefined are empty, booleans `true`/`false`, dates ISO 8601 UTC,
 * arrays and objects JSON text, numbers and bigints as digits. Text that could be read as a
 * formula is prefixed with `'` (ADR-016); a negative amount is a number and stays as it is.
 */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    return FORMULA_LEAD.test(value) && !NEGATIVE_NUMBER.test(value) ? `'${value}` : value;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (value instanceof Date) return value.toISOString();
  // JSON text starts with `{`, `[` or a quote, never a formula lead.
  return JSON.stringify(value);
}

/** RFC 4180: a field with a comma, quote or line break is quoted, quotes doubled. */
export function quoteField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One record as a CSV line ending in CRLF. */
export function csvRow(values: readonly unknown[]): string {
  return `${values.map((value) => quoteField(formatCell(value))).join(",")}\r\n`;
}
