import "server-only";
import { sql } from "drizzle-orm";
import { amountDue } from "../../billing/balance";
import type { Transaction } from "../../db/tenant";
import { inProperties, rowsOf, todayIn, type ScopedProperty } from "../common";

/*
 * Overdue dues (F16.1, A132): invoices of kind `cycle`, `adhoc` or `deposit`, `issued` or
 * `partially_paid`, past their due date (today is not overdue; the late-fee grace days don't
 * matter) with an amount due above 0. The amount is billing's `amountDue`, read in chunks; when
 * feature 6 changes that function and the paid statuses, this metric follows unchanged.
 */

/** Most invoice ids in one `amountDue` read. */
export const AMOUNT_DUE_CHUNK = 1000;

export interface OverdueRow {
  invoiceId: string;
  number: string;
  residentId: string;
  residentName: string;
  propertyId: string;
  propertyName: string;
  /** `YYYY-MM-DD`. */
  dueDate: string;
  daysOverdue: number;
  amountDuePaise: number;
}

export interface OverdueMetric {
  invoices: number;
  residents: number;
  totalPaise: number;
}

/**
 * Every overdue invoice for the counted properties in the stable order (days overdue, most
 * first; then number), `minDays` or more days late. The count, the page and the export are all
 * slices of this one list, so they can't disagree.
 */
export async function overdueAll(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  minDays = 0,
): Promise<OverdueRow[]> {
  if (properties.length === 0) return [];
  const today = todayIn(now, sql`p.timezone`);
  const candidates = await rowsOf<{
    id: string;
    number: string;
    resident_id: string;
    resident_name: string;
    property_id: string;
    property_name: string;
    due_date: string;
    days_overdue: number;
  }>(
    tx,
    sql`
      select i.id, i.number, i.resident_id, res.full_name as resident_name, p.id as property_id,
             p.name as property_name, i.due_date::text as due_date,
             (${today} - i.due_date)::int as days_overdue
        from invoices i
        join properties p on p.id = i.property_id and p.org_id = i.org_id
        join residents res on res.id = i.resident_id and res.org_id = i.org_id
       where ${inProperties(sql`i.property_id`, properties)}
         and i.kind in ('cycle', 'adhoc', 'deposit')
         and i.status in ('issued', 'partially_paid')
         and i.due_date < ${today}
         and (${today} - i.due_date) >= ${minDays}::int
       order by (${today} - i.due_date) desc, i.number, i.id`,
  );
  const due = new Map<string, number>();
  for (let at = 0; at < candidates.length; at += AMOUNT_DUE_CHUNK) {
    const chunk = candidates.slice(at, at + AMOUNT_DUE_CHUNK).map((row) => row.id);
    for (const [id, paise] of await amountDue(tx, chunk)) due.set(id, paise);
  }
  return candidates
    .filter((row) => (due.get(row.id) ?? 0) > 0)
    .map((row) => ({
      invoiceId: row.id,
      number: row.number,
      residentId: row.resident_id,
      residentName: row.resident_name,
      propertyId: row.property_id,
      propertyName: row.property_name,
      dueDate: row.due_date,
      daysOverdue: row.days_overdue,
      amountDuePaise: due.get(row.id)!,
    }));
}

export function overdueMetric(rows: readonly OverdueRow[]): OverdueMetric {
  return {
    invoices: rows.length,
    residents: new Set(rows.map((row) => row.residentId)).size,
    totalPaise: rows.reduce((sum, row) => sum + row.amountDuePaise, 0),
  };
}
