import "server-only";
import { sql } from "drizzle-orm";
import { formatReceiptNumber } from "@/lib/payments/labels";
import type { Transaction } from "../db/tenant";

/**
 * The next receipt number of the organisation, `RCT-000001` and so on, gap-free (A118). The
 * `receipt_sequences` row is created on first use and locked by the `UPDATE … RETURNING` until
 * the transaction ends: a rolled-back transaction gives its number back, and two concurrent
 * writers take turns. It is always the last lock a payment write takes (spec "Lock order").
 * A number is given only when a payment succeeds.
 */
export async function nextReceiptNumber(tx: Transaction, orgId: string): Promise<string> {
  await tx.execute(
    sql`insert into receipt_sequences (org_id, next_number) values (${orgId}, 1)
        on conflict (org_id) do nothing`,
  );
  const { rows } = await tx.execute<{ taken: string }>(
    sql`update receipt_sequences set next_number = next_number + 1
         where org_id = ${orgId} returning (next_number - 1)::text as taken`,
  );
  return formatReceiptNumber(Number(rows[0]!.taken));
}
