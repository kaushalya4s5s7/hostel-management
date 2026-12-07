/*
 * Cell parsers shared by the import kinds (spec bulk-import "Fields per kind"): money in rupees
 * with up to two decimals, dates as `YYYY-MM-DD` or `DD/MM/YYYY`, yes/no. Pure.
 */

/**
 * Rupees as typed (`1500`, `1,500.50`, `₹ 2000`) → integer paise; `null` when it isn't an amount
 * with at most two decimals. Negative amounts parse (a sign is allowed) so a rule can refuse them
 * by range rather than by format.
 */
export function parseRupees(text: string): number | null {
  const cleaned = text.replace(/^(?:₹|rs\.?|inr)\s*/i, "").replace(/[,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const paise = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(paise)) return null;
  return match[1] === "-" ? -paise : paise;
}

/** A calendar date as `YYYY-MM-DD` from `YYYY-MM-DD` or `DD/MM/YYYY`; `null` if not a real date. */
export function parseDate(text: string): string | null {
  const value = text.trim();
  let iso: string | null = null;
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (dmy) iso = `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) iso = value;
  if (!iso) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

/** yes/no (also true/false, y/n, 1/0); blank is `false`; anything else `null`. */
export function parseYesNo(text: string): boolean | null {
  const value = text.trim().toLowerCase();
  if (value === "") return false;
  if (["yes", "y", "true", "1"].includes(value)) return true;
  if (["no", "n", "false", "0"].includes(value)) return false;
  return null;
}
