import "server-only";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { bedAllocatable } from "../inventory/conditions";
import { loadBed, loadProperty } from "../inventory/common";
import { loadResident } from "../residents/common";
import {
  dateField,
  expireStaleHolds,
  followBed,
  idField,
  mapStayConflict,
  openPeriod,
  periodStart,
  validation,
  type AllocationDeps,
} from "./common";

/*
 * Holds (F3.1): a hold reserves a bed for a resident until `hold_expires_at`. Nothing runs to
 * expire it: every reader treats `hold_expires_at <= now` as vacant, and the next write that
 * touches the bed marks it `expired` in its own transaction (ADR-007, lazy expiry).
 */

const HOURS_MAX = 720;

export const holdBedSchema = z.strictObject({
  residentId: idField,
  bedId: idField,
  startDate: dateField("the start date"),
  hours: z
    .number({ error: "Enter the hold length in hours." })
    .int("Use whole hours.")
    .min(1, "Hold for at least 1 hour.")
    .max(HOURS_MAX, `Hold for at most ${HOURS_MAX} hours.`)
    .optional(),
});

export interface HoldResult {
  stayId: string;
  bedId: string;
  /** ISO instant. */
  holdExpiresAt: string;
  /** True when the same resident already held this bed and that hold is returned unchanged. */
  existing: boolean;
}

/**
 * `holdBed` (`allocation.manage`, AC1–AC3): reserves a ready bed for a resident the caller can
 * see, from `startDate` (today or later in the property's time zone) for `hours` (1–720) or
 * the property's `hold_hours`. A bed that isn't allocatable → `BED_NOT_SELLABLE`; a bed with a
 * live hold or an overlapping stay → `BED_UNAVAILABLE` (the exclusion constraint decides, so a
 * race has one winner); a second live hold for the resident → `RESIDENT_HAS_HOLD`; the same
 * resident holding the same bed again returns the live hold. The resident's preferred property
 * becomes the bed's. Audited as `stay.held`, naming any stale hold this write expired.
 */
export async function holdBed(
  ctx: Parameters<typeof loadResident>[1],
  rawInput: z.input<typeof holdBedSchema>,
  deps: AllocationDeps = {},
): Promise<HoldResult> {
  const input = holdBedSchema.parse(rawInput);
  const clock = deps.clock ?? systemClock;
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        const now = clock.now();
        // Lock order everywhere: resident, bed, then the property (shared).
        const resident = await loadResident(
          tx,
          ctx,
          "allocation.manage",
          input.residentId,
          "update",
        );
        const bed = await loadBed(tx, ctx, "allocation.manage", input.bedId, "update");
        const property = await loadProperty(tx, ctx, "allocation.manage", bed.propertyId, "share");
        if (propertyDate(now, property.timezone) > input.startDate) {
          throw validation("startDate", "Choose today or a later date.");
        }
        if (!(await bedAllocatable(tx, bed.id))) {
          throw new AppError(
            "BED_NOT_SELLABLE",
            "This bed isn't ready to be allocated. Choose a ready bed.",
          );
        }
        const expired = await expireStaleHolds(tx, bed.id, now);

        const [live] = await tx
          .select()
          .from(stays)
          .where(
            and(
              eq(stays.residentId, resident.id),
              eq(stays.kind, "hold"),
              eq(stays.status, "active"),
              gt(stays.holdExpiresAt, now),
            ),
          );
        if (live) {
          if (live.bedId === bed.id) {
            return {
              stayId: live.id,
              bedId: live.bedId,
              holdExpiresAt: live.holdExpiresAt!.toISOString(),
              existing: true,
            };
          }
          throw new AppError(
            "RESIDENT_HAS_HOLD",
            "This resident already has a bed on hold. Cancel that hold first.",
          );
        }

        const hours = input.hours ?? property.holdHours;
        if (hours < 1) {
          throw validation(
            "hours",
            "This property doesn't hold beds by default. Enter how many hours to hold.",
          );
        }
        const holdExpiresAt = new Date(now.getTime() + hours * 3_600_000);
        const [row] = await tx
          .insert(stays)
          .values({
            orgId: ctx.orgId,
            propertyId: bed.propertyId,
            residentId: resident.id,
            bedId: bed.id,
            kind: "hold",
            status: "active",
            period: openPeriod(input.startDate),
            holdExpiresAt,
            createdBy: ctx.userId,
          })
          .returning();
        await followBed(tx, resident.id, bed.propertyId, now);
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "stay.held",
          entity: { type: "stay", id: row!.id },
          propertyId: bed.propertyId,
          after: {
            residentId: resident.id,
            bedId: bed.id,
            startDate: periodStart(row!.period),
            holdExpiresAt: holdExpiresAt.toISOString(),
            hours,
            ...(expired.length > 0 ? { expiredStayIds: expired } : {}),
          },
        });
        return {
          stayId: row!.id,
          bedId: bed.id,
          holdExpiresAt: holdExpiresAt.toISOString(),
          existing: false,
        };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    throw mapStayConflict(error);
  }
}
