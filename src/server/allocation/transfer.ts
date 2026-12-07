import "server-only";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { beds, notices, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { authorize } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import { bedAllocatable } from "../inventory/conditions";
import { loadBed, loadProperty, reasonField } from "../inventory/common";
import { loadResident } from "../residents/common";
import {
  dateField,
  expireStaleHolds,
  followBed,
  idempotencyKeyField,
  idField,
  loadStay,
  mapStayConflict,
  openPeriod,
  periodStart,
  stayByKey,
  uniqueViolationOf,
  validation,
  type AllocationDeps,
} from "./common";

/*
 * Transfer (F3.3): moves a checked-in resident to another bed in one transaction. The old stay
 * ends on the effective date (`[start, effective)`, its rate and start untouched, so what was
 * billed before stays as it was), a new checked-in stay starts that day on the new bed, linked
 * to the old one. The old stay closes only if the new one is created: the exclusion constraint
 * can refuse the insert, and then nothing else happened.
 */

const PAISE_MAX = 100_000_000_000;

export const transferResidentSchema = z.strictObject({
  stayId: idField,
  toBedId: idField,
  /** Defaults to today in the old property's time zone; earlier only with `stay.backdate`. */
  effectiveDate: dateField("the effective date").optional(),
  reason: reasonField,
  /** The new monthly rate in paise; the old rate continues when none is given. */
  newRatePaise: z
    .number({ error: "Enter the new monthly rate." })
    .int("Use whole paise.")
    .min(0, "The rate can't be negative.")
    .max(PAISE_MAX, "That amount is too large.")
    .optional(),
  idempotencyKey: idempotencyKeyField,
});

export interface TransferResult {
  /** The new stay. */
  stayId: string;
  previousStayId: string;
  toBedId: string;
  effectiveDate: string;
  existing: boolean;
}

/**
 * `transferResident` (`allocation.manage`, AC12, AC13). Only a checked-in active stay can be
 * transferred (`INVALID_TRANSITION`); the target must be another bed (`VALIDATION_FAILED`) the
 * caller sees and that is allocatable (`BED_NOT_SELLABLE`); the effective date is after the old
 * stay's start and not after today (`EFFECTIVE_DATE_INVALID`), earlier than today only with
 * `stay.backdate` (`BACKDATE_NOT_ALLOWED`); a reason is required. A target taken by anyone else,
 * including a racing assignment → `BED_UNAVAILABLE` with the old stay, the old bed and the audit
 * log untouched. The resident's own live hold on the target is closed. The old bed becomes
 * `cleaning` (when it was ready). A retry with the same key returns the first result. Audited
 * as `stay.transferred`.
 */
export async function transferResident(
  ctx: AuthzCtx,
  rawInput: z.input<typeof transferResidentSchema>,
  deps: AllocationDeps = {},
): Promise<TransferResult> {
  const input = transferResidentSchema.parse(rawInput);
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();

  const firstResult = () =>
    withTenant(
      ctx,
      async (tx) => {
        const first = await stayByKey(tx, "idempotencyKey", input.idempotencyKey);
        if (!first || first.previousStayId !== input.stayId) return null;
        authorize(ctx, "allocation.manage", { orgId: ctx.orgId, propertyId: first.propertyId });
        return {
          stayId: first.id,
          previousStayId: first.previousStayId,
          toBedId: first.bedId,
          effectiveDate: first.billingStart!,
          existing: true,
        };
      },
      database,
    );

  try {
    return await withTenant(
      ctx,
      async (tx): Promise<TransferResult> => {
        const now = clock.now();
        // Lock order everywhere: resident, beds (by id), properties (shared), then the stay.
        const seen = await loadStay(tx, ctx, "allocation.manage", input.stayId);
        const resident = await loadResident(
          tx,
          ctx,
          "allocation.manage",
          seen.residentId,
          "update",
        );

        const retried = await stayByKey(tx, "idempotencyKey", input.idempotencyKey);
        if (retried) {
          if (retried.previousStayId !== seen.id) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return {
            stayId: retried.id,
            previousStayId: seen.id,
            toBedId: retried.bedId,
            effectiveDate: retried.billingStart!,
            existing: true,
          };
        }

        const lockedBeds = new Map<string, typeof beds.$inferSelect>();
        for (const bedId of [seen.bedId, input.toBedId].sort()) {
          if (!lockedBeds.has(bedId)) {
            lockedBeds.set(bedId, await loadBed(tx, ctx, "allocation.manage", bedId, "update"));
          }
        }
        const fromBed = lockedBeds.get(seen.bedId)!;
        const toBed = lockedBeds.get(input.toBedId)!;
        const fromProperty = await loadProperty(
          tx,
          ctx,
          "allocation.manage",
          fromBed.propertyId,
          "share",
        );
        if (toBed.propertyId !== fromBed.propertyId) {
          await loadProperty(tx, ctx, "allocation.manage", toBed.propertyId, "share");
        }
        const old = await loadStay(tx, ctx, "allocation.manage", input.stayId, "update");

        if (old.kind !== "stay" || old.status !== "active" || old.checkedInAt === null) {
          throw new AppError(
            "INVALID_TRANSITION",
            old.kind === "stay" && old.status === "active"
              ? "Only a resident who has checked in can be transferred. Cancel this arrival and assign again."
              : "This stay isn't current, so it can't be transferred.",
          );
        }
        if (toBed.id === old.bedId) {
          throw validation("toBedId", "Choose a different bed.");
        }
        // checkout-and-settlement (D16): a notice belongs to one stay, so a transfer waits.
        const [underNotice] = await tx
          .select({ id: notices.id })
          .from(notices)
          .where(and(eq(notices.stayId, old.id), eq(notices.status, "active")));
        if (underNotice) {
          throw new AppError(
            "INVALID_TRANSITION",
            "This resident has given notice. Withdraw it before a transfer.",
          );
        }

        const today = propertyDate(now, fromProperty.timezone);
        const effectiveDate = input.effectiveDate ?? today;
        if (effectiveDate <= periodStart(old.period) || effectiveDate > today) {
          throw new AppError(
            "EFFECTIVE_DATE_INVALID",
            effectiveDate > today
              ? "The effective date can't be in the future. Hold the bed and transfer on the day."
              : "The effective date must be after the day the resident moved in.",
          );
        }
        const backdated = effectiveDate < today;
        if (backdated && !roleAllows(ctx.role, "stay.backdate")) {
          throw new AppError(
            "BACKDATE_NOT_ALLOWED",
            "Only an owner or admin can transfer with an earlier effective date.",
          );
        }
        if (!(await bedAllocatable(tx, toBed.id))) {
          throw new AppError(
            "BED_NOT_SELLABLE",
            "This bed isn't ready to be allocated. Choose a ready bed.",
          );
        }
        const expired = await expireStaleHolds(tx, toBed.id, now);

        // The resident's own live hold on the target is consumed by the transfer.
        const [ownHold] = await tx
          .select({ id: stays.id })
          .from(stays)
          .where(
            and(
              eq(stays.residentId, resident.id),
              eq(stays.bedId, toBed.id),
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

        const newRate = input.newRatePaise ?? old.monthlyRatePaise!;
        await tx
          .update(stays)
          .set({
            status: "ended",
            period: `[${periodStart(old.period)},${effectiveDate})`,
            transferReason: input.reason,
            updatedAt: now,
          })
          .where(eq(stays.id, old.id));
        const [created] = await tx
          .insert(stays)
          .values({
            orgId: ctx.orgId,
            propertyId: toBed.propertyId,
            residentId: resident.id,
            bedId: toBed.id,
            kind: "stay",
            status: "active",
            period: openPeriod(effectiveDate),
            monthlyRatePaise: newRate,
            depositPaise: old.depositPaise,
            billingCycle: old.billingCycle,
            billingStart: effectiveDate,
            checkedInAt: now,
            rulesAckAt: old.rulesAckAt,
            keysIssued: old.keysIssued,
            backdated,
            previousStayId: old.id,
            fromHoldId: ownHold?.id ?? null,
            transferReason: input.reason,
            idempotencyKey: input.idempotencyKey,
            createdBy: ctx.userId,
          })
          .returning();
        // The old bed is inspected before it is given to anyone (PRD transfer journey).
        if (fromBed.condition === "ready") {
          await tx.update(beds).set({ condition: "cleaning" }).where(eq(beds.id, fromBed.id));
        }
        await followBed(tx, resident.id, toBed.propertyId, now);
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "stay.transferred",
          entity: { type: "stay", id: created!.id },
          propertyId: toBed.propertyId,
          reason: input.reason,
          before: {
            stayId: old.id,
            bedId: old.bedId,
            propertyId: old.propertyId,
            monthlyRatePaise: old.monthlyRatePaise,
          },
          after: {
            stayId: created!.id,
            bedId: toBed.id,
            propertyId: toBed.propertyId,
            monthlyRatePaise: newRate,
            residentId: resident.id,
            effectiveDate,
            backdated,
            ...(ownHold ? { closedHoldId: ownHold.id } : {}),
            ...(expired.length > 0 ? { expiredStayIds: expired } : {}),
          },
        });
        return {
          stayId: created!.id,
          previousStayId: old.id,
          toBedId: toBed.id,
          effectiveDate,
          existing: false,
        };
      },
      database,
    );
  } catch (error) {
    const mapped = mapStayConflict(error);
    if (mapped !== error || uniqueViolationOf(error) === "stays_org_idempotency_key") {
      const first = await firstResult();
      if (first) return first;
    }
    throw mapped;
  }
}
