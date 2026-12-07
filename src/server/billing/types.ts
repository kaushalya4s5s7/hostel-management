import type { CreditLine } from "@/lib/billing/credit";
import type { ChargeInput, PlannedLine, StayInput } from "@/lib/billing/plan";

/*
 * The shapes the billing engine passes around: a property's billing context, what a chunk of
 * residents loads, and what a plan says to issue. Types only, so the engine, the credit planning
 * and the preview share them without importing each other.
 */

/** A property as billing needs it: policy, time zone and the cycle start month. */
export interface PropertyContext {
  id: string;
  orgId: string;
  orgName: string;
  name: string;
  address: string;
  timezone: string;
  billingDay: number;
  graceDays: number;
  lateFeePaise: number;
  cycleStartMonth: number;
  status: "active" | "archived";
}

export interface StayRow extends StayInput {
  residentId: string;
  previousStayId: string | null;
  depositPaise: number;
  room: string;
  bed: string;
}

/** A live cycle invoice that billed days of an ended stay, with what it asks for now. */
export interface BilledInvoice {
  id: string;
  number: string;
  /** Its total plus its live adjustments: what a credit may not take below 0. */
  adjustedTotalPaise: number;
}

/** What credits need of a chunk: the billed lines of ended stays that reach past their end. */
export interface CreditSources {
  lines: {
    invoiceId: string;
    kind: string;
    description: string;
    amountPaise: number;
    stayId: string;
    stayChargeId: string | null;
    periodFrom: string;
    periodTo: string;
  }[];
  invoices: Map<string, BilledInvoice>;
}

export interface ChunkData {
  residents: Map<string, { name: string; phone: string }>;
  stays: Map<string, StayRow[]>;
  /** Residents who already hold a live cycle invoice for the run's period. */
  invoiced: Set<string>;
  /** Stays that already have a live deposit invoice. */
  deposited: Set<string>;
  /** The charges of each stay's chain, by stay id. */
  charges: Map<string, ChargeInput[]>;
  credits: CreditSources;
}

/** One credit adjustment to issue: the lines credited against one invoice. */
export interface PlannedCredit {
  invoice: BilledInvoice;
  /** The ended stay's bed, for the snapshot. */
  room: string;
  bed: string;
  lines: CreditLine[];
  totalPaise: number;
}

/** One resident's share of a run: what would be issued, with no database access. */
export interface ResidentPlan {
  residentId: string;
  name: string;
  /** The resident already holds a live cycle invoice for the period: nothing to issue. */
  skipped: boolean;
  /** The cycle invoice's lines (discounts capped); empty when there is nothing to bill. */
  lines: PlannedLine[];
  totalPaise: number;
  beds: { room: string; bed: string }[];
  /** Deposit invoices to issue next to the cycle invoice (first billing of a chain's first stay). */
  deposits: { stayId: string; amountPaise: number; room: string; bed: string }[];
  /** Credits for days billed after an ended stay's end (a transfer ended it mid-period). */
  credits: PlannedCredit[];
}
