import "server-only";
import { sql } from "drizzle-orm";
import { clampCredit, creditLines, type CreditLine } from "@/lib/billing/credit";
import { inList } from "../db/in-list";
import type { Transaction } from "../db/tenant";
import type { ChunkData, CreditSources, PlannedCredit, StayRow } from "./types";

/**
 * Loads, for the ended stays among `stays` whose coverage reaches past their end, the lines their
 * live cycle invoices billed, and each such invoice's adjusted total (its total plus its live
 * adjustments), in two grouped queries.
 */
export async function loadCreditSources(
  tx: Transaction,
  orgId: string,
  stays: readonly StayRow[],
): Promise<CreditSources> {
  const sources: CreditSources = { lines: [], invoices: new Map() };
  const overbilled = stays.filter(
    (stay) => stay.end !== null && stay.coverage !== null && stay.coverage > stay.end,
  );
  if (overbilled.length === 0) return sources;
  const ends = new Map(overbilled.map((stay) => [stay.id, stay.end!]));
  const { rows } = await tx.execute<{
    invoice_id: string;
    number: string;
    kind: string;
    description: string;
    amount_paise: string;
    stay_id: string;
    stay_charge_id: string | null;
    period_from: string;
    period_to: string;
    adjusted_total: string;
  }>(sql`
    select l.invoice_id, i.number, l.kind, l.description, l.amount_paise::text, l.stay_id,
           l.stay_charge_id, l.period_from::text, l.period_to::text,
           (i.total_paise + coalesce((
              select sum(a.total_paise) from invoices a
               where a.adjusts_invoice_id = i.id and a.org_id = i.org_id and a.status <> 'void'
           ), 0))::text as adjusted_total
      from invoice_lines l
      join invoices i on i.id = l.invoice_id and i.org_id = l.org_id
     where l.org_id = ${orgId} and i.kind = 'cycle' and i.status <> 'void'
       and l.kind in ('rent', 'proration', 'fee', 'extra', 'discount', 'concession')
       and l.period_from is not null
       and ${inList(
         sql`l.stay_id::text`,
         overbilled.map((stay) => stay.id),
       )}
     order by i.number, l.position`);
  for (const row of rows) {
    const end = ends.get(row.stay_id)!;
    if (row.period_to <= end) continue;
    sources.lines.push({
      invoiceId: row.invoice_id,
      kind: row.kind,
      description: row.description,
      amountPaise: Number(row.amount_paise),
      stayId: row.stay_id,
      stayChargeId: row.stay_charge_id,
      periodFrom: row.period_from,
      periodTo: row.period_to,
    });
    sources.invoices.set(row.invoice_id, {
      id: row.invoice_id,
      number: row.number,
      adjustedTotalPaise: Number(row.adjusted_total),
    });
  }
  return sources;
}

/**
 * The credits a resident's ended stays are owed (spec "Credits for an ended stay"): for each
 * stay whose coverage runs past its end, its billed lines are mirrored over the days after the
 * end, one adjustment per invoice that billed them, clamped so no invoice's adjusted total goes
 * below 0. Pure.
 */
export function planCredits(data: ChunkData, residentId: string): PlannedCredit[] {
  const perInvoice = new Map<string, { lines: CreditLine[]; room: string; bed: string }>();
  for (const stay of data.stays.get(residentId) ?? []) {
    if (stay.end === null || stay.coverage === null || stay.coverage <= stay.end) continue;
    const billed = data.credits.lines.filter((line) => line.stayId === stay.id);
    for (const credit of creditLines(billed, stay.end, stay.coverage)) {
      const group = perInvoice.get(credit.invoiceId) ?? {
        lines: [],
        room: stay.room,
        bed: stay.bed,
      };
      group.lines.push(credit);
      perInvoice.set(credit.invoiceId, group);
    }
  }
  const planned: PlannedCredit[] = [];
  for (const [invoiceId, group] of perInvoice) {
    const invoice = data.credits.invoices.get(invoiceId)!;
    const lines = clampCredit(group.lines, invoice.adjustedTotalPaise);
    if (lines.length === 0) continue;
    planned.push({
      invoice,
      room: group.room,
      bed: group.bed,
      lines,
      totalPaise: lines.reduce((sum, line) => sum + line.amountPaise, 0),
    });
  }
  return planned;
}
