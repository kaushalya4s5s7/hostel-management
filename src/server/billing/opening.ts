import "server-only";
import { and, eq } from "drizzle-orm";
import { residents } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { formatDay } from "@/lib/stays";
import { notFound, uniqueViolation, type Actor } from "./common";
import { issueInvoice, loadPropertyContext, type IssuedInvoice } from "./engine";

/*
 * Opening balances (spec bulk-import F5.4, A161): the dues a resident carries over from the old
 * system. An invoice of kind `opening_balance` with one line, its own gap-free number, a snapshot
 * that carries where the figure comes from, one ledger transaction of type `opening_balance`
 * (receivable +amount, revenue_rent -amount, memo = the provenance), no late-fee job and the
 * audit row `invoice.issued`. At most one live opening balance per resident (a unique index):
 * a correction is a void and a new import.
 */

export interface OpeningBalanceInput {
  orgId: string;
  propertyId: string;
  residentId: string;
  amountPaise: number;
  issueDate: string;
  dueDate: string;
  provenance: NonNullable<InvoiceSnapshot["provenance"]>;
  actor: NonNullable<Actor>;
  jobMaxAttempts?: number;
}

/** The provenance as the ledger memo (a sentence a person can read in the ledger). */
export function provenanceMemo(p: OpeningBalanceInput["provenance"]): string {
  return [
    `Opening balance as of ${p.cutoverDate}`,
    `source: ${p.source}`,
    `note: ${p.batchNote}`,
    ...(p.rowNote ? [`row note: ${p.rowNote}`] : []),
    `import ${p.batchId}`,
  ].join("; ");
}

/**
 * Issues one opening balance on the caller's transaction (the import's commit job, one
 * savepoint per row). The resident is locked first, then the sequence (billing's lock order). A
 * second live opening balance for the resident is `CONFLICT`, decided by the unique index.
 */
export async function issueOpeningBalance(
  tx: Transaction,
  input: OpeningBalanceInput,
): Promise<IssuedInvoice> {
  const [resident] = await tx
    .select()
    .from(residents)
    .where(and(eq(residents.id, input.residentId), eq(residents.orgId, input.orgId)))
    .for("update");
  if (!resident) throw notFound();
  const property = await loadPropertyContext(tx, input.orgId, input.propertyId);
  try {
    return await issueInvoice(tx, {
      property,
      residentId: resident.id,
      resident: { name: resident.fullName, phone: resident.phoneE164 },
      stayId: null,
      kind: "opening_balance",
      periodStart: null,
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      lines: [
        {
          kind: "opening_balance",
          description: `Opening balance as of ${formatDay(input.provenance.cutoverDate)}`,
          amountPaise: input.amountPaise,
          stayId: null,
          stayChargeId: null,
          periodFrom: null,
          periodTo: null,
          capped: false,
        },
      ],
      beds: [],
      lateFee: false,
      actor: input.actor,
      ledgerType: "opening_balance",
      memo: provenanceMemo(input.provenance),
      provenance: input.provenance,
      auditAction: "invoice.issued",
      auditExtra: { importBatchId: input.provenance.batchId },
      jobMaxAttempts: input.jobMaxAttempts,
    });
  } catch (error) {
    if (uniqueViolation(error) === "invoices_opening_balance_key") {
      throw new AppError("CONFLICT", "This resident already has an opening balance.");
    }
    throw error;
  }
}
