/** Words for payments, shared by the staff pages, the resident portal and the receipt PDF. */

export const PAYMENT_METHOD_LABELS = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  upi_offline: "UPI (paid directly)",
  online: "Online",
  opening_balance: "Opening balance (imported)",
} as const;

export const PAYMENT_STATUS_LABELS = {
  pending: "Pending",
  succeeded: "Received",
  failed: "Failed",
  reversed: "Reversed",
} as const;

export const PROOF_STATUS_LABELS = {
  pending: "Waiting for review",
  accepted: "Accepted",
  rejected: "Rejected",
} as const;

/** The methods staff may record by hand, and the ones a resident may claim. */
export const OFFLINE_METHODS = ["cash", "bank_transfer", "upi_offline"] as const;
export type OfflineMethod = (typeof OFFLINE_METHODS)[number];

/** Whether the method needs a reference (the UTR or transaction id). */
export function needsReference(method: string): boolean {
  return method === "bank_transfer" || method === "upi_offline";
}

/** The most paise one payment may hold (spec "Large amounts"). */
export const PAYMENT_MAX_PAISE = 1_000_000_000_000;

/** `RCT-000123` from its number. */
export function formatReceiptNumber(n: number): string {
  return `RCT-${String(n).padStart(6, "0")}`;
}
