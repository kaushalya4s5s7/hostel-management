/** Words and helpers for recurring charges, shared by the staff pages. */

export const CHARGE_KIND_LABELS = {
  fee: "Fee",
  extra: "Extra",
  discount: "Discount",
  concession: "Concession",
} as const;

export const CHARGE_KINDS = ["fee", "extra", "discount", "concession"] as const;
export type ChargeKindValue = (typeof CHARGE_KINDS)[number];

/** Discounts and concessions take money off an invoice. */
export function takesOff(kind: ChargeKindValue): boolean {
  return kind === "discount" || kind === "concession";
}

/**
 * A rupee amount as typed (at most two decimals) to integer paise, or `undefined` when blank or
 * not a number, so the server says what is wrong ("Enter the amount") instead of the browser.
 */
export function paiseFromRupees(text: string): number | undefined {
  const trimmed = text.trim().replace(/,/g, "");
  if (trimmed === "" || !/^\d*\.?\d{0,2}$/.test(trimmed) || trimmed === ".") return undefined;
  return Math.round(Number(trimmed) * 100);
}
