import "server-only";
import { inArray } from "drizzle-orm";
import { invoices } from "../db/schema";
import type { Transaction } from "../db/tenant";

/**
 * The one read of what invoices still ask for (spec "Amount due"): the total, plus the
 * non-void adjustments, minus payment allocations. Until the corrections and payments arrive
 * (billing-05, feature 6) it is the total. Feature 6 changes only this function and the paid
 * statuses; every page and service reads amounts due here.
 */
export async function amountDue(
  tx: Transaction,
  invoiceIds: readonly string[],
): Promise<Map<string, number>> {
  const due = new Map<string, number>();
  if (invoiceIds.length === 0) return due;
  const rows = await tx
    .select({ id: invoices.id, totalPaise: invoices.totalPaise })
    .from(invoices)
    .where(inArray(invoices.id, [...invoiceIds]));
  for (const row of rows) due.set(row.id, row.totalPaise);
  return due;
}
