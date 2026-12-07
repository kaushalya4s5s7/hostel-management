import "server-only";
import { sql } from "drizzle-orm";
import { propertyDate } from "@/lib/dates";
import type { Transaction } from "../db/tenant";
import type { Actor } from "./common";
import { issueCredit, loadChunk, loadPropertyContext, lockResidents } from "./engine";
import { planCredits } from "./credit-plan";

export interface ReconciledStay {
  /** Credit adjustments issued (one per invoice that billed days after the stay's end). */
  credits: number;
  /** Their (negative) total. */
  totalPaise: number;
}

/**
 * `reconcileEndedStay` (spec "Credits for an ended stay", A82): for an ended stay whose coverage
 * runs past its end (a transfer ended it mid-period after it was billed), issues one
 * `stay_credit` adjustment per invoice that billed the days after the end, each line mirroring a
 * billed line of that stay over the credited days pro rata, with the adjusted total kept at or
 * above 0. No approval; audited `invoice.credited`. The stay's coverage then becomes its end, so
 * a second call does nothing. The cycle run does the same for every resident it examines;
 * feature 7 calls this at exit. Runs in the caller's `withTenant` transaction: it locks the
 * resident first and takes the number sequence last.
 */
export async function reconcileEndedStay(
  tx: Transaction,
  stayId: string,
  actor: Actor,
  options: { now: Date; jobId?: string | null; runId?: string | null },
): Promise<ReconciledStay> {
  const { rows } = await tx.execute<{ org_id: string; property_id: string; resident_id: string }>(
    sql`select org_id, property_id, resident_id from stays where id = ${stayId}`,
  );
  const stay = rows[0];
  if (!stay) return { credits: 0, totalPaise: 0 };
  await lockResidents(tx, stay.org_id, [stay.resident_id]);
  const property = await loadPropertyContext(tx, stay.org_id, stay.property_id);
  // The period start only matters for the cycle invoice a run issues; a credit has no period.
  const data = await loadChunk(tx, property, "1970-01-01", [stay.resident_id]);
  const target = {
    property,
    periodStart: "1970-01-01",
    actor,
    runId: options.runId ?? null,
    jobId: options.jobId ?? null,
    now: options.now,
  };
  const issueDate = propertyDate(options.now, property.timezone);
  const result: ReconciledStay = { credits: 0, totalPaise: 0 };
  const resident = data.residents.get(stay.resident_id)!;
  // Only this stay's credits: the stays that share an invoice with it are looked at together.
  const onlyThis = {
    ...data,
    stays: new Map([
      [stay.resident_id, (data.stays.get(stay.resident_id) ?? []).filter((s) => s.id === stayId)],
    ]),
  };
  for (const credit of planCredits(onlyThis, stay.resident_id)) {
    const issued = await issueCredit(tx, target, resident, stay.resident_id, credit, issueDate);
    result.credits += 1;
    result.totalPaise += issued.totalPaise;
  }
  return result;
}
