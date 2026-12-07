/*
 * What an invoice stores to draw itself without asking anyone else (P34, spec "Snapshot"): the
 * organisation, property, resident (phone masked), bed, lines, dates, the late-fee policy and,
 * for an adjustment, the invoice it adjusts. The PDF reads only this, so it never changes.
 */

export interface SnapshotLine {
  kind: string;
  description: string;
  amountPaise: number;
  periodFrom: string | null;
  periodTo: string | null;
  capped: boolean;
}

export interface InvoiceSnapshot {
  version: 1;
  number: string;
  kind: "cycle" | "adhoc" | "deposit" | "adjustment" | "opening_balance";
  organization: { name: string };
  property: { name: string; address: string };
  /** The phone is masked to its last 4 digits; an ID number is never stored (N6). */
  resident: { name: string; phoneMasked: string };
  beds: { room: string; bed: string }[];
  /** The days the lines cover: the first line's start to the last line's end. */
  period: { from: string; to: string } | null;
  issueDate: string;
  dueDate: string;
  lines: SnapshotLine[];
  totalPaise: number;
  /** The late-fee policy at issue; null when there is none. */
  lateFee: { amountPaise: number; graceDays: number; appliesFrom: string } | null;
  /** For an opening balance: where the figure comes from (bulk import, F5.4). */
  provenance?: {
    source: string;
    batchNote: string;
    rowNote: string | null;
    cutoverDate: string;
    batchId: string;
  };
  /** For an adjustment: the invoice it corrects and why. */
  adjusts: {
    invoiceId: string;
    number: string;
    reason: "manual" | "stay_credit" | "late_fee";
    note: string | null;
  } | null;
}

/** `+919876543210` → `••••3210`. */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  return `••••${digits.slice(-4)}`;
}

/** The first start and last end of the lines that carry a period. */
export function periodOf(
  lines: readonly { periodFrom: string | null; periodTo: string | null }[],
): { from: string; to: string } | null {
  let from: string | null = null;
  let to: string | null = null;
  for (const line of lines) {
    if (line.periodFrom && (from === null || line.periodFrom < from)) from = line.periodFrom;
    if (line.periodTo && (to === null || line.periodTo > to)) to = line.periodTo;
  }
  return from && to ? { from, to } : null;
}
