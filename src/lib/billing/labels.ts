/** Words for billing, shared by the staff pages, the resident portal and the PDF. */

export const INVOICE_KIND_LABELS = {
  cycle: "Rent invoice",
  adhoc: "One-off invoice",
  deposit: "Deposit invoice",
  adjustment: "Adjustment",
  opening_balance: "Opening balance",
} as const;

export const INVOICE_STATUS_LABELS = {
  issued: "Issued",
  partially_paid: "Partly paid",
  paid: "Paid",
  void: "Void",
} as const;

export const ADJUSTMENT_REASON_LABELS = {
  manual: "Correction",
  stay_credit: "Credit for days after the stay ended",
  late_fee: "Late fee",
} as const;

export const LINE_KIND_LABELS = {
  rent: "Rent",
  proration: "Rent (part of a period)",
  deposit: "Deposit",
  fee: "Fee",
  extra: "Extra",
  discount: "Discount",
  concession: "Concession",
  late_fee: "Late fee",
  adjustment: "Adjustment",
  opening_balance: "Opening balance",
} as const;

export const RUN_STATUS_LABELS = {
  queued: "Waiting to start",
  running: "Running",
  completed: "Completed",
  failed: "Stopped",
} as const;

/** A failed run's reason in words (`last_error` holds a code, never a message). */
export function runFailureLabel(code: string | null): string {
  if (code === "ORG_READ_ONLY") {
    return "The organisation became read-only. Renew the plan, then resume the run.";
  }
  return "The run stopped before it finished. Resume it to bill the residents still missing.";
}
