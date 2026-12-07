import "server-only";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { BILLING_CYCLE_VALUES, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { authorize } from "../identity/authorize";
import { bedAllocatable } from "../inventory/conditions";
import { loadBed, loadProperty } from "../inventory/common";
import { loadResident } from "../residents/common";
import {
  dateField,
  expireStaleHolds,
  followBed,
  idempotencyKeyField,
  idField,
  mapStayConflict,
  openPeriod,
  periodStart,
  stayByKey,
  uniqueViolationOf,
  validation,
  type AllocationDeps,
} from "./common";

/*
 * Assigning a bed (F3.2): an expected arrival from a start date, with the agreed rate, deposit
 * and billing cycle as a snapshot. The bed is Reserved, the resident stays a prospect until
 * check-in. The database decides who wins a race (the two exclusion constraints), so this code
 * never relies on a pre-check for the bed; the retry key makes a double submit safe (ADR-008).
 */

const PAISE_MAX = 100_000_000_000;

const paise = (label: string) =>
  z
    .number({ error: `Enter ${label}.` })
    .int("Use whole paise.")
    .min(0, `${label.charAt(0).toUpperCase()}${label.slice(1)} can't be negative.`)
    .max(PAISE_MAX, "That amount is too large.");

export const assignBedSchema = z.strictObject({
  residentId: idField,
  bedId: idField,
  startDate: dateField("the start date"),
  monthlyRatePaise: paise("the monthly rate"),
  depositPaise: paise("the deposit"),
  billingCycle: z.enum(BILLING_CYCLE_VALUES, { error: "Choose a billing cycle." }),
  idempotencyKey: idempotencyKeyField,
});

export interface AssignResult {
  stayId: string;
  bedId: string;
  /** True when this is the result of an earlier request with the same idempotency key. */
  existing: boolean;
}

/**
 * `assignBed` (`allocation.manage`, AC4, AC5): creates an expected arrival. The bed must be
 * allocatable (`BED_NOT_SELLABLE`); another stay or another resident's live hold →
 * `BED_UNAVAILABLE`; the resident's own live hold on the bed is closed and remembered; a resident
 * with an active stay → `RESIDENT_HAS_STAY`. A retry with the same key returns the first result
 * and writes nothing. Audited as `stay.assigned` with the rate snapshot.
 */
export async function assignBed(
  ctx: AuthzCtx,
  rawInput: z.input<typeof assignBedSchema>,
  deps: AllocationDeps = {},
): Promise<AssignResult> {
  const input = assignBedSchema.parse(rawInput);
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();

  /** The stay an earlier request with this key created, for this resident. */
  const firstResult = () =>
    withTenant(
      ctx,
      async (tx) => {
        const resident = await loadResident(tx, ctx, "allocation.manage", input.residentId);
        const first = await stayByKey(tx, "idempotencyKey", input.idempotencyKey);
        if (!first) return null;
        if (first.residentId !== resident.id || first.kind !== "stay") {
          throw validation("idempotencyKey", "Reload the page and try again.");
        }
        authorize(ctx, "allocation.manage", { orgId: ctx.orgId, propertyId: first.propertyId });
        return { stayId: first.id, bedId: first.bedId, existing: true };
      },
      database,
    );

  try {
    return await withTenant(
      ctx,
      async (tx): Promise<AssignResult> => {
        const now = clock.now();
        // Lock order everywhere: resident, bed, then the property (shared).
        const resident = await loadResident(
          tx,
          ctx,
          "allocation.manage",
          input.residentId,
          "update",
        );
        const retried = await stayByKey(tx, "idempotencyKey", input.idempotencyKey);
        if (retried) {
          if (retried.residentId !== resident.id || retried.kind !== "stay") {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          authorize(ctx, "allocation.manage", { orgId: ctx.orgId, propertyId: retried.propertyId });
          return { stayId: retried.id, bedId: retried.bedId, existing: true };
        }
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

        const [alreadyHere] = await tx
          .select({ id: stays.id })
          .from(stays)
          .where(
            and(
              eq(stays.residentId, resident.id),
              eq(stays.kind, "stay"),
              eq(stays.status, "active"),
            ),
          );
        if (alreadyHere) {
          throw new AppError(
            "RESIDENT_HAS_STAY",
            "This resident already has a bed. Transfer them instead of assigning a new one.",
          );
        }

        // The resident's own live hold on this bed is closed by the assignment; another
        // resident's hold stays and the exclusion constraint refuses the insert.
        const [ownHold] = await tx
          .select({ id: stays.id })
          .from(stays)
          .where(
            and(
              eq(stays.residentId, resident.id),
              eq(stays.bedId, bed.id),
              eq(stays.kind, "hold"),
              eq(stays.status, "active"),
              gt(stays.holdExpiresAt, now),
            ),
          )
          .for("update");
        if (ownHold) {
          await tx
            .update(stays)
            .set({ status: "ended", updatedAt: now })
            .where(eq(stays.id, ownHold.id));
        }

        const [row] = await tx
          .insert(stays)
          .values({
            orgId: ctx.orgId,
            propertyId: bed.propertyId,
            residentId: resident.id,
            bedId: bed.id,
            kind: "stay",
            status: "active",
            period: openPeriod(input.startDate),
            monthlyRatePaise: input.monthlyRatePaise,
            depositPaise: input.depositPaise,
            billingCycle: input.billingCycle,
            fromHoldId: ownHold?.id ?? null,
            idempotencyKey: input.idempotencyKey,
            createdBy: ctx.userId,
          })
          .returning();
        await followBed(tx, resident.id, bed.propertyId, now);
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "stay.assigned",
          entity: { type: "stay", id: row!.id },
          propertyId: bed.propertyId,
          after: {
            residentId: resident.id,
            bedId: bed.id,
            startDate: periodStart(row!.period),
            monthlyRatePaise: input.monthlyRatePaise,
            depositPaise: input.depositPaise,
            billingCycle: input.billingCycle,
            ...(ownHold ? { closedHoldId: ownHold.id } : {}),
            ...(expired.length > 0 ? { expiredStayIds: expired } : {}),
          },
        });
        return { stayId: row!.id, bedId: bed.id, existing: false };
      },
      database,
    );
  } catch (error) {
    // A concurrent request with the same key may have won: its result is the answer.
    const mapped = mapStayConflict(error);
    if (mapped !== error || uniqueViolationOf(error) === "stays_org_idempotency_key") {
      const first = await firstResult();
      if (first) return first;
    }
    throw mapped;
  }
}
