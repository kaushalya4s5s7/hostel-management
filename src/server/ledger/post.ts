import "server-only";
import { and, eq } from "drizzle-orm";
import { ledgerEntries, ledgerTransactions } from "../db/schema";
import type { Transaction } from "../db/tenant";

/** The accounts of ADR-006. Debit is positive, credit negative. */
export type LedgerAccount = (typeof ledgerEntries.$inferInsert)["account"];
export type LedgerTransactionType = (typeof ledgerTransactions.$inferInsert)["type"];

export interface LedgerEntryInput {
  account: LedgerAccount;
  /** Signed paise, not 0. */
  amountPaise: number;
}

export interface PostTransactionInput {
  orgId: string;
  residentId: string | null;
  type: LedgerTransactionType;
  /** What the posting is for: `invoice` and the invoice's id, for example. */
  source: { type: string; id: string };
  memo?: string | null;
  /** The member who caused it; null for the system (a job). */
  createdBy: string | null;
  /** Entries of amount 0 are dropped; the rest must sum to 0. */
  entries: readonly LedgerEntryInput[];
  /** The transaction this one undoes (a void); at most once, the database holds it. */
  reversesTransactionId?: string;
}

/**
 * Writes one ledger transaction and its entries in the caller's transaction (invariant 2): the
 * entries sum to zero (checked here, and again at commit by a deferred database trigger), and
 * the rows are never updated or deleted afterwards. Returns the transaction's id.
 */
export async function postTransaction(
  tx: Transaction,
  input: PostTransactionInput,
): Promise<string> {
  const entries = input.entries.filter((entry) => entry.amountPaise !== 0);
  let sum = 0;
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.amountPaise)) {
      throw new RangeError("ledger entries are whole paise");
    }
    sum += entry.amountPaise;
  }
  if (sum !== 0) throw new RangeError(`ledger entries sum to ${sum}, not zero`);

  const [row] = await tx
    .insert(ledgerTransactions)
    .values({
      orgId: input.orgId,
      residentId: input.residentId,
      type: input.type,
      sourceType: input.source.type,
      sourceId: input.source.id,
      reversesTransactionId: input.reversesTransactionId,
      memo: input.memo ?? null,
      createdBy: input.createdBy,
    })
    .returning({ id: ledgerTransactions.id });
  if (entries.length > 0) {
    await tx.insert(ledgerEntries).values(
      entries.map((entry) => ({
        orgId: input.orgId,
        transactionId: row!.id,
        residentId: input.residentId,
        account: entry.account,
        amountPaise: entry.amountPaise,
      })),
    );
  }
  return row!.id;
}

/**
 * Posts the exact opposite of a transaction (a void, doc 04 §4.2.6): every entry negated, linked
 * through `reverses_transaction_id`, which is unique, so a transaction is reversed at most once
 * (a second attempt fails with a unique violation).
 */
export async function reverseTransaction(
  tx: Transaction,
  orgId: string,
  transactionId: string,
  options: { createdBy: string | null; memo?: string },
): Promise<string> {
  const [original] = await tx
    .select()
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.id, transactionId), eq(ledgerTransactions.orgId, orgId)));
  if (!original) throw new Error("reverseTransaction: no such ledger transaction");
  const entries = await tx
    .select({ account: ledgerEntries.account, amountPaise: ledgerEntries.amountPaise })
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.transactionId, transactionId), eq(ledgerEntries.orgId, orgId)));
  return postTransaction(tx, {
    orgId,
    residentId: original.residentId,
    type: "reversal",
    source: { type: original.sourceType, id: original.sourceId },
    memo: options.memo ?? `Reverses ${transactionId}`,
    createdBy: options.createdBy,
    entries: entries.map((entry) => ({ account: entry.account, amountPaise: -entry.amountPaise })),
    reversesTransactionId: transactionId,
  });
}

/** A line as far as the ledger cares: its kind and signed amount. */
export interface PostingLine {
  kind: string;
  amountPaise: number;
}

/**
 * The postings of an issued invoice (spec "Ledger"): `receivable` +total; `revenue_rent`
 * −(rent + proration − discounts − concessions); `revenue_fees` −(fees + extras + late fees);
 * `deposit_liability` −deposit. A deposit never counts as revenue (F11.3). Amounts are signed
 * as the lines are, so an adjustment or a credit posts the opposite way.
 */
export function invoicePosting(lines: readonly PostingLine[]): LedgerEntryInput[] {
  let receivable = 0;
  let rent = 0;
  let fees = 0;
  let deposit = 0;
  for (const line of lines) {
    receivable += line.amountPaise;
    switch (line.kind) {
      case "rent":
      case "proration":
      case "opening_balance":
      case "discount":
      case "concession":
        rent += line.amountPaise;
        break;
      case "deposit":
        deposit += line.amountPaise;
        break;
      default:
        // fee, extra, late_fee and a bare adjustment line
        fees += line.amountPaise;
    }
  }
  return [
    { account: "receivable", amountPaise: receivable },
    { account: "revenue_rent", amountPaise: -rent },
    { account: "revenue_fees", amountPaise: -fees },
    { account: "deposit_liability", amountPaise: -deposit },
  ];
}
