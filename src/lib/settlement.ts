import { daysBetween } from "./billing/dates";
import { MAX_PAISE, roundHalfUp } from "./billing/proration";

/** Words and arithmetic of a settlement (spec checkout-and-settlement): pure, no server imports. */

/** Fixed limits (D11): not operational knobs. */
export const MAX_DEDUCTIONS = 20;
export const MAX_CHECKLIST_ITEMS = 30;
export const MAX_EVIDENCE_FILES = 20;
export const MAX_DEDUCTION_PAISE = MAX_PAISE;

export const DEDUCTION_CATEGORIES = [
  "damage",
  "missing_item",
  "cleaning",
  "notice_shortfall",
  "unpaid_charges_other",
] as const;
export type DeductionCategory = (typeof DEDUCTION_CATEGORIES)[number];

export const DEDUCTION_CATEGORY_LABELS: Record<DeductionCategory, string> = {
  damage: "Damage",
  missing_item: "Missing item",
  cleaning: "Cleaning",
  notice_shortfall: "Notice shortfall",
  unpaid_charges_other: "Other unpaid charges",
};

export const CHECKLIST_CONDITIONS = ["ok", "damaged", "missing", "dirty"] as const;
export type ChecklistCondition = (typeof CHECKLIST_CONDITIONS)[number];

export const SETTLEMENT_STATUSES = [
  "draft",
  "pending_approval",
  "disputed",
  "returned",
  "approved",
  "closed",
  "refunded",
  "cancelled",
] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  disputed: "Disputed",
  returned: "Returned",
  approved: "Approved",
  closed: "Closed",
  refunded: "Refunded",
  cancelled: "Cancelled",
};

/** Statuses in which the inspection, deductions and evidence may still change. */
export const EDITABLE_STATUSES: readonly SettlementStatus[] = ["draft", "returned", "disputed"];

/** Statuses a resident may see (a draft, returned or cancelled settlement is staff-only). */
export const RESIDENT_VISIBLE_STATUSES: readonly SettlementStatus[] = [
  "pending_approval",
  "disputed",
  "approved",
  "closed",
  "refunded",
];

export interface SettlementFigures {
  /** Deposit held. */
  H: number;
  /** Dues (Σ receivable; negative is a credit). */
  D: number;
  /** Deductions. */
  Q: number;
  /** Dues offset: the part of the deposit that pays the dues. */
  O: number;
  /** Credit due: what the organisation owes besides the deposit. */
  C: number;
  /** Refundable balance. */
  R: number;
  /** Dues still owed after the settlement. */
  U: number;
}

/**
 * The live figures (spec "Live figures"): `O = min(max(D, 0), H − Q)`, `C = max(−D, 0)`,
 * `R = H − Q − O + C`, `U = max(D, 0) − O`. `Q > H` is refused by the services before this is
 * used for anything stored; here it is clamped so R never goes negative.
 */
export function settlementFigures(input: {
  depositHeld: number;
  dues: number;
  deductions: readonly number[];
}): SettlementFigures {
  const H = input.depositHeld;
  const D = input.dues;
  const Q = input.deductions.reduce((sum, amount) => sum + amount, 0);
  const room = Math.max(H - Q, 0);
  const O = Math.min(Math.max(D, 0), room);
  const C = Math.max(-D, 0);
  const R = room - O + C;
  const U = Math.max(D, 0) - O;
  return { H, D, Q, O, C, R, U };
}

/**
 * The part of the deposit invoiced (`H`) that was actually paid (review-round-1 AC5): `H` minus
 * what is still unpaid on the deposit invoices, never below 0. An invoiced deposit is a liability
 * at once (ADR-028), so the settlement shows both figures.
 */
export function depositPaid(depositInvoiced: number, unpaidOnDepositInvoices: number): number {
  return Math.max(depositInvoiced - Math.max(unpaidOnDepositInvoices, 0), 0);
}

export interface PaidBreakdown {
  /** The deposit the resident actually paid: allocations to the deposit invoices. */
  depositPaid: number;
  /** The unpaid part of the deposit invoice, cancelled against the deposit it would have funded. */
  unpaidDepositCancelled: number;
  /** Other dues (rent, charges) paid out of the deposit the resident actually paid. */
  duesOffsetFromPaid: number;
}

/**
 * The ledger's figures read by payment (review-round-1 AC14). The ledger's dues offset `O` mixes
 * two things: the unpaid deposit invoice cancelling itself, and real dues paid out of a paid
 * deposit. Here they are apart, so "dues offset" never counts money that was not received.
 * When the deductions fit in the paid deposit,
 * `depositPaid − Q − duesOffsetFromPaid + C = R`.
 */
export function paidBreakdown(
  figures: Pick<SettlementFigures, "H" | "O">,
  unpaidOnDepositInvoices: number,
): PaidBreakdown {
  const paid = depositPaid(figures.H, unpaidOnDepositInvoices);
  const cancelled = Math.min(figures.H - paid, figures.O);
  return {
    depositPaid: paid,
    unpaidDepositCancelled: cancelled,
    duesOffsetFromPaid: figures.O - cancelled,
  };
}

/**
 * The refundable balance from payment records alone (review-round-1 AC14): the deposit paid,
 * less deductions, less the dues other than the unpaid deposit invoice (a negative figure is a
 * credit and is added), never below 0. `settlementFigures` gives the same `R` from the ledger,
 * because an unpaid deposit invoice is in both the deposit invoiced and the dues and cancels
 * out; the tests check the two against each other.
 */
export function refundFromPayments(input: {
  depositPaid: number;
  otherDues: number;
  deductions: readonly number[];
}): number {
  const Q = input.deductions.reduce((sum, amount) => sum + amount, 0);
  return Math.max(input.depositPaid - Q - input.otherDues, 0);
}

/**
 * The suggested `notice_shortfall` deduction (D12): `round_half_up(monthly rate × shortfall days
 * / days in the monthly period that contains the exit date)`. 0 when the exit is not early.
 */
export function shortfallSuggestion(
  monthlyRatePaise: number,
  exitDate: string,
  computedExitDate: string,
  period: { start: string; end: string },
): number {
  const shortfall = daysBetween(exitDate, computedExitDate);
  if (shortfall <= 0) return 0;
  return roundHalfUp(monthlyRatePaise, shortfall, daysBetween(period.start, period.end));
}
