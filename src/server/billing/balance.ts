import "server-only";
import { sql } from "drizzle-orm";
import { inList } from "../db/in-list";
import type { Transaction } from "../db/tenant";

/**
 * The one read of what invoices still ask for (spec "Amount due"): the total, plus the
 * non-void adjustments, minus payment allocations. An adjustment is not payable on its own: its
 * amount due is 0, it changes the invoice it adjusts. Payments (feature 6) changed only this function (and
 * `allocatedPaise`) and the paid statuses; every page and service reads amounts due here. Row
 * level security scopes the read to the transaction's organisation.
 */
export async function amountDue(
  tx: Transaction,
  invoiceIds: readonly string[],
): Promise<Map<string, number>> {
  const due = new Map<string, number>();
  if (invoiceIds.length === 0) return due;
  const { rows } = await tx.execute<{
    id: string;
    kind: string;
    total: string;
    adjustments: string;
  }>(sql`
    select i.id, i.kind, i.total_paise::text as total,
           coalesce((select sum(a.total_paise) from invoices a
                      where a.adjusts_invoice_id = i.id and a.org_id = i.org_id
                        and a.status <> 'void'), 0)::text as adjustments
      from invoices i
     where ${inList(sql`i.id::text`, invoiceIds)}`);
  const allocated = await allocatedPaise(tx, invoiceIds);
  for (const row of rows) {
    due.set(
      row.id,
      row.kind === "adjustment"
        ? 0
        : Number(row.total) + Number(row.adjustments) - (allocated.get(row.id) ?? 0),
    );
  }
  return due;
}

/**
 * What payments have been allocated to each invoice: the live (not released) allocations. A void
 * checks it (`HAS_PAYMENTS`) and `amountDue` subtracts it.
 */
export async function allocatedPaise(
  tx: Transaction,
  invoiceIds: readonly string[],
): Promise<Map<string, number>> {
  const allocated = new Map(invoiceIds.map((id) => [id, 0]));
  if (invoiceIds.length === 0) return allocated;
  const { rows } = await tx.execute<{ invoice_id: string; allocated: string }>(sql`
    select invoice_id, sum(amount_paise)::text as allocated
      from payment_allocations
     where released_at is null and ${inList(sql`invoice_id::text`, invoiceIds)}
     group by invoice_id`);
  for (const row of rows) allocated.set(row.invoice_id, Number(row.allocated));
  return allocated;
}

/** An invoice's total plus its live adjustments (a correction may not take it below 0). */
export async function adjustedTotal(tx: Transaction, invoiceId: string): Promise<number> {
  const { rows } = await tx.execute<{ adjusted: string }>(sql`
    select (i.total_paise + coalesce((select sum(a.total_paise) from invoices a
                                       where a.adjusts_invoice_id = i.id and a.org_id = i.org_id
                                         and a.status <> 'void'), 0))::text as adjusted
      from invoices i where i.id = ${invoiceId}`);
  return Number(rows[0]!.adjusted);
}
