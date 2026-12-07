import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/tenant";

export interface ResidentBalances {
  /** Σ `receivable` of the resident: what they owe (negative: a credit). */
  duesPaise: number;
  /** −Σ `deposit_liability`: the deposit the organisation holds for them. */
  depositHeldPaise: number;
}

/**
 * A resident's dues and deposit held, straight from the ledger (doc 04 §4.2.6): two sums on
 * `ledger_entries(org_id, resident_id, account)`. Call inside `withTenant`; lock the resident row
 * first when the figures decide a write.
 */
export async function residentBalances(
  tx: Transaction,
  orgId: string,
  residentId: string,
): Promise<ResidentBalances> {
  const result = await tx.execute<{ dues: string; deposit: string }>(sql`
    select coalesce(sum(amount_paise) filter (where account = 'receivable'), 0)::text as dues,
           (-coalesce(sum(amount_paise) filter (where account = 'deposit_liability'), 0))::text
             as deposit
      from ledger_entries
     where org_id = ${orgId} and resident_id = ${residentId}
       and account in ('receivable', 'deposit_liability')`);
  const row = result.rows[0]!;
  return { duesPaise: Number(row.dues), depositHeldPaise: Number(row.deposit) };
}
