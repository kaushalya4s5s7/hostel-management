import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/tenant";

/**
 * The next invoice number of the organisation, `INV-000001` and so on, gap-free across every
 * kind (A88). The `invoice_sequences` row is created on first use and then locked by the
 * `UPDATE … RETURNING` until the transaction ends: a rolled-back transaction gives its number
 * back, and two concurrent writers take turns. It is always the last lock a billing write takes
 * (spec "Lock order").
 */
export async function nextInvoiceNumber(tx: Transaction, orgId: string): Promise<string> {
  await tx.execute(
    sql`insert into invoice_sequences (org_id, next_number) values (${orgId}, 1)
        on conflict (org_id) do nothing`,
  );
  const { rows } = await tx.execute<{ taken: string }>(
    sql`update invoice_sequences set next_number = next_number + 1
         where org_id = ${orgId} returning (next_number - 1)::text as taken`,
  );
  return formatInvoiceNumber(Number(rows[0]!.taken));
}

export function formatInvoiceNumber(n: number): string {
  return `INV-${String(n).padStart(6, "0")}`;
}
