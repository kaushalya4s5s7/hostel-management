import "server-only";
import { eq } from "drizzle-orm";
import { recordAudit } from "../audit/record";
import { residents, stays } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { followBed, openPeriod } from "./common";

/*
 * Current occupancy for the bulk import (bulk-import-06): one resident already living in a bed
 * becomes an active, checked-in stay in one step: what `assignBed` then `checkIn` write, with the
 * moved-in date as the check-in date and a later billing start (the cutover). The caller (the
 * import's commit, one savepoint per row) has checked the bed and the resident; the two
 * exclusion constraints still decide a race, and a violation propagates to the caller.
 */

export interface ImportedStayInput {
  orgId: string;
  propertyId: string;
  residentId: string;
  bedId: string;
  movedIn: string;
  billingStart: string;
  monthlyRatePaise: number;
  depositPaise: number;
  billingCycle: "monthly" | "quarterly" | "semester" | "annual";
  actor: { userId: string; role: string };
  importBatchId: string;
  now: Date;
}

export async function placeImportedStay(
  tx: Transaction,
  input: ImportedStayInput,
): Promise<{ stayId: string }> {
  await tx
    .select({ id: residents.id })
    .from(residents)
    .where(eq(residents.id, input.residentId))
    .for("update");
  const [row] = await tx
    .insert(stays)
    .values({
      orgId: input.orgId,
      propertyId: input.propertyId,
      residentId: input.residentId,
      bedId: input.bedId,
      kind: "stay",
      status: "active",
      period: openPeriod(input.movedIn),
      monthlyRatePaise: input.monthlyRatePaise,
      depositPaise: input.depositPaise,
      billingCycle: input.billingCycle,
      billingStart: input.billingStart,
      checkedInAt: input.now,
      rulesAckAt: input.now,
      keysIssued: true,
      backdated: true,
      createdBy: input.actor.userId,
    })
    .returning({ id: stays.id });
  await tx
    .update(residents)
    .set({ status: "active", updatedAt: input.now })
    .where(eq(residents.id, input.residentId));
  await followBed(tx, input.residentId, input.propertyId, input.now);
  const actor = { userId: input.actor.userId, role: input.actor.role as never };
  for (const action of ["stay.assigned", "stay.checked_in"]) {
    await recordAudit(tx, {
      orgId: input.orgId,
      actor,
      action,
      entity: { type: "stay", id: row!.id },
      propertyId: input.propertyId,
      after: {
        residentId: input.residentId,
        bedId: input.bedId,
        startDate: input.movedIn,
        billingStart: input.billingStart,
        monthlyRatePaise: input.monthlyRatePaise,
        depositPaise: input.depositPaise,
        billingCycle: input.billingCycle,
        importBatchId: input.importBatchId,
      },
    });
  }
  return { stayId: row!.id };
}
