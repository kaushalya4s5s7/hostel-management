import "server-only";
import { sql } from "drizzle-orm";
import { addDays } from "@/lib/billing/dates";
import { periodContaining } from "@/lib/billing/periods";
import type { Transaction } from "../db/tenant";
import type { Actor } from "./common";
import { reconcileEndedStay } from "./credits";
import { billChunk, loadChunk, loadPropertyContext, lockResidents } from "./engine";

export interface FinalBilling {
  /** Credit adjustments issued for days billed at or after the exit. */
  credits: number;
  /** Invoices issued for the days never billed (the cycle invoice). */
  invoices: number;
}

/**
 * `finalizeEndedStay` (spec checkout-and-settlement "Final billing"): for a stay that has just
 * ended, credits every day billed at or after its end (`reconcileEndedStay`, A82) and bills the
 * days never billed up to the end through the engine's single-resident path. The invoice is the
 * cycle invoice of the stay's billing period that contains the day before the end, or, when
 * that period's cycle invoice already exists, of the next period (the catch-up a run would do).
 * It is issued now and due today. A deposit that was never invoiced during the stay is not
 * invoiced now (review-round-1 AC17); a later cycle run finds nothing more to bill for the stay. Runs in the caller's `withTenant`
 * transaction after the stay row ended (lock order: resident, then invoices, then the number
 * sequence).
 */
export async function finalizeEndedStay(
  tx: Transaction,
  stayId: string,
  actor: Actor,
  options: { now: Date },
): Promise<FinalBilling> {
  const { rows } = await tx.execute<{ org_id: string; property_id: string; resident_id: string }>(
    sql`select org_id, property_id, resident_id from stays where id = ${stayId}`,
  );
  const stay = rows[0];
  if (!stay) return { credits: 0, invoices: 0 };
  await lockResidents(tx, stay.org_id, [stay.resident_id]);
  const credited = await reconcileEndedStay(tx, stayId, actor, { now: options.now });

  const property = await loadPropertyContext(tx, stay.org_id, stay.property_id);
  const rulesOf = (cycle: "monthly" | "quarterly" | "semester" | "annual") => ({
    cycle,
    billingDay: property.billingDay,
    cycleStartMonth: property.cycleStartMonth,
  });
  // Read after the credits: coverage now stops at the end of the stay.
  const probe = await loadChunk(tx, property, "1970-01-01", [stay.resident_id]);
  const row = (probe.stays.get(stay.resident_id) ?? []).find((s) => s.id === stayId);
  if (!row || row.end === null) return { credits: credited.credits, invoices: 0 };
  if (row.coverage !== null && row.coverage >= row.end) {
    return { credits: credited.credits, invoices: 0 };
  }

  const period = periodContaining(addDays(row.end, -1), rulesOf(row.cycle));
  const taken = await loadChunk(tx, property, period.start, [stay.resident_id]);
  const periodStart = taken.invoiced.has(stay.resident_id) ? period.end : period.start;
  const result = await billChunk(
    tx,
    { property, periodStart, actor, runId: null, jobId: null, now: options.now },
    [stay.resident_id],
    { withoutDeposits: true },
  );
  return { credits: credited.credits + result.credits, invoices: result.invoices };
}
