import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { residents, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import { loadBed, loadProperty } from "../inventory/common";
import { loadResident } from "../residents/common";
import {
  dateField,
  idempotencyKeyField,
  idField,
  loadStay,
  mapStayConflict,
  openPeriod,
  stayByKey,
  uniqueViolationOf,
  validation,
  type AllocationDeps,
} from "./common";

/*
 * Check-in (F6.1): the physical arrival of an expected arrival. It records what billing
 * (feature 5) will read (the billing start date = the arrival date, with the rate, deposit and
 * cycle the stay already holds) and makes the resident `active`. Once: a second check-in is
 * `ALREADY_CHECKED_IN`, a retry with the same key returns the first result.
 */

export const checkInSchema = z.strictObject({
  stayId: idField,
  /** Defaults to today in the property's time zone; earlier only with `stay.backdate`. */
  arrivalDate: dateField("the arrival date").optional(),
  rulesAck: z
    .boolean({ error: "Confirm the resident acknowledged the house rules." })
    .refine((value) => value === true, "Confirm the resident acknowledged the house rules."),
  keysIssued: z.boolean({ error: "Say whether keys were handed over." }),
  idempotencyKey: idempotencyKeyField,
});

export interface CheckInResult {
  stayId: string;
  bedId: string;
  /** The arrival date, which is also the billing start date. */
  arrivalDate: string;
  existing: boolean;
}

/**
 * `checkIn` (`allocation.checkin`, AC9–AC11): confirms the arrival of an expected arrival.
 * A hold, or a stay that is cancelled, expired or ended → `INVALID_TRANSITION`; a stay already
 * checked in → `ALREADY_CHECKED_IN`; `rulesAck` false → `VALIDATION_FAILED`; a future arrival
 * date → `VALIDATION_FAILED`; an earlier date without `stay.backdate` (owner, admin) →
 * `BACKDATE_NOT_ALLOWED`; an arrival that would overlap another stay on the bed →
 * `BED_UNAVAILABLE`. The stay's period then starts on the arrival date and the resident becomes
 * `active`. Audited as `stay.checked_in` (arrival date, keys, backdated or not).
 */
export async function checkIn(
  ctx: AuthzCtx,
  rawInput: z.input<typeof checkInSchema>,
  deps: AllocationDeps = {},
): Promise<CheckInResult> {
  const input = checkInSchema.parse(rawInput);
  const clock = deps.clock ?? systemClock;
  try {
    return await withTenant(
      ctx,
      async (tx): Promise<CheckInResult> => {
        const now = clock.now();
        // Lock order everywhere: resident, bed, property (shared), then the stay itself.
        const seen = await loadStay(tx, ctx, "allocation.checkin", input.stayId);
        const resident = await loadResident(
          tx,
          ctx,
          "allocation.checkin",
          seen.residentId,
          "update",
        );
        const bed = await loadBed(tx, ctx, "allocation.checkin", seen.bedId, "update");
        const property = await loadProperty(tx, ctx, "allocation.checkin", bed.propertyId, "share");
        const stay = await loadStay(tx, ctx, "allocation.checkin", input.stayId, "update");

        const sameKey = await stayByKey(tx, "checkInKey", input.idempotencyKey);
        if (sameKey) {
          if (sameKey.id !== stay.id) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return {
            stayId: stay.id,
            bedId: stay.bedId,
            arrivalDate: stay.billingStart!,
            existing: true,
          };
        }

        if (stay.kind === "hold") {
          throw new AppError(
            "INVALID_TRANSITION",
            "A hold can't be checked in. Assign the bed first.",
          );
        }
        if (stay.status !== "active") {
          throw new AppError("INVALID_TRANSITION", `This arrival is already ${stay.status}.`);
        }
        if (stay.checkedInAt !== null) {
          throw new AppError("ALREADY_CHECKED_IN", "This resident has already checked in.");
        }

        const today = propertyDate(now, property.timezone);
        const arrivalDate = input.arrivalDate ?? today;
        if (arrivalDate > today) {
          throw validation("arrivalDate", "The arrival date can't be in the future.");
        }
        const backdated = arrivalDate < today;
        if (backdated && !roleAllows(ctx.role, "stay.backdate")) {
          throw new AppError(
            "BACKDATE_NOT_ALLOWED",
            "Only an owner or admin can check in with an earlier arrival date.",
          );
        }

        await tx
          .update(stays)
          .set({
            period: openPeriod(arrivalDate),
            billingStart: arrivalDate,
            checkedInAt: now,
            rulesAckAt: now,
            keysIssued: input.keysIssued,
            backdated,
            checkInKey: input.idempotencyKey,
            updatedAt: now,
          })
          .where(eq(stays.id, stay.id));
        await tx
          .update(residents)
          .set({ status: "active", updatedAt: now })
          .where(eq(residents.id, resident.id));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "stay.checked_in",
          entity: { type: "stay", id: stay.id },
          propertyId: stay.propertyId,
          after: {
            residentId: resident.id,
            bedId: stay.bedId,
            arrivalDate,
            billingStart: arrivalDate,
            keysIssued: input.keysIssued,
            backdated,
            monthlyRatePaise: stay.monthlyRatePaise,
            depositPaise: stay.depositPaise,
            billingCycle: stay.billingCycle,
          },
        });
        return { stayId: stay.id, bedId: stay.bedId, arrivalDate, existing: false };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    // A concurrent request with the same key may have won: its result is the answer.
    const mapped = mapStayConflict(error);
    if (uniqueViolationOf(error) === "stays_org_check_in_key") {
      const first = await withTenant(
        ctx,
        async (tx) => {
          const row = await stayByKey(tx, "checkInKey", input.idempotencyKey);
          if (!row || row.id !== input.stayId) return null;
          return {
            stayId: row.id,
            bedId: row.bedId,
            arrivalDate: row.billingStart!,
            existing: true,
          };
        },
        deps.database ?? db(),
      );
      if (first) return first;
    }
    throw mapped;
  }
}
