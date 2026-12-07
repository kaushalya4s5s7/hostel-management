import "server-only";
import { sql } from "drizzle-orm";
import { inList } from "../db/in-list";
import type { Transaction } from "../db/tenant";

/**
 * The coverage of stays (spec "Words"): the end of the days their rent has been billed for, read
 * in one grouped query for a whole chunk. It is the latest end of a rent or proration line on a
 * live (non-void) invoice, cut back to where a `stay_credit` adjustment starts crediting (a
 * transfer that ended the stay mid-period). A stay with no rent billed yet has no entry.
 * Voiding an invoice therefore takes its days out of the coverage, and the next pass bills them.
 */
export async function loadCoverage(
  tx: Transaction,
  orgId: string,
  stayIds: readonly string[],
): Promise<Map<string, string>> {
  const coverage = new Map<string, string>();
  if (stayIds.length === 0) return coverage;
  const { rows } = await tx.execute<{
    stay_id: string;
    billed_to: string | null;
    credited_from: string | null;
  }>(sql`
    select l.stay_id,
           max(l.period_to) filter (where l.amount_paise > 0)::text as billed_to,
           min(l.period_from) filter (
             where l.amount_paise < 0 and i.adjustment_reason = 'stay_credit')::text as credited_from
      from invoice_lines l
      join invoices i on i.id = l.invoice_id and i.org_id = l.org_id
     where l.org_id = ${orgId} and l.kind in ('rent', 'proration') and i.status <> 'void'
       and ${inList(sql`l.stay_id::text`, stayIds)}
     group by l.stay_id`);
  for (const row of rows) {
    if (!row.billed_to) continue;
    coverage.set(
      row.stay_id,
      row.credited_from && row.credited_from < row.billed_to ? row.credited_from : row.billed_to,
    );
  }
  return coverage;
}
