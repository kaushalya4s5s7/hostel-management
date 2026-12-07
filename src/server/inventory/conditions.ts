import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { BED_CONDITIONS } from "@/lib/bed-state";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { beds, properties } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import {
  assertPropertyWritable,
  idField,
  loadBed,
  reasonField,
  type InventoryDeps,
} from "./common";
import { staysByBed } from "./stays";

/*
 * Bed conditions and allocatability (F2.2, F2.3). A bed's condition is ready, cleaning,
 * maintenance or blocked; wardens and maintenance staff change it (`inventory.condition`) with a
 * reason, and `bedAllocatable` is the one answer feature 4's hold and assign must ask.
 */

export const setBedConditionSchema = z.strictObject({
  bedId: idField,
  condition: z.enum(BED_CONDITIONS, { error: "Choose a condition." }),
  reason: reasonField,
});

/**
 * `setBedCondition` (`inventory.condition`, AC8): changes a bed's condition with a reason. A bed
 * of another organisation or outside the caller's scope → `NOT_FOUND`; a role without the
 * permission (an accountant) → `FORBIDDEN`; an archived bed or archived property →
 * `INVALID_TRANSITION`; blocking a bed that has a stay → `BED_OCCUPIED`. Setting the condition
 * a bed already has changes and records nothing. Audited as `bed.condition_changed` with the
 * condition before and after, and the reason.
 */
export async function setBedCondition(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setBedConditionSchema>,
  deps: InventoryDeps = {},
): Promise<{ bedId: string; condition: (typeof BED_CONDITIONS)[number]; changed: boolean }> {
  const input = setBedConditionSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const bed = await loadBed(tx, ctx, "inventory.condition", input.bedId, "update");
      await assertPropertyWritable(tx, ctx, "inventory.condition", bed.propertyId);
      if (bed.archivedAt) throw new AppError("INVALID_TRANSITION", "This bed is archived.");
      if (bed.condition === input.condition) {
        return { bedId: bed.id, condition: bed.condition, changed: false };
      }
      if (
        input.condition === "blocked" &&
        (await staysByBed(tx, [bed.id], (deps.clock ?? systemClock).now())).has(bed.id)
      ) {
        throw new AppError(
          "BED_OCCUPIED",
          "This bed has a resident or a hold, so it can't be blocked.",
        );
      }
      await tx.update(beds).set({ condition: input.condition }).where(eq(beds.id, bed.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "bed.condition_changed",
        entity: { type: "bed", id: bed.id },
        propertyId: bed.propertyId,
        reason: input.reason,
        before: { condition: bed.condition },
        after: { condition: input.condition },
      });
      return { bedId: bed.id, condition: input.condition, changed: true };
    },
    deps.database ?? db(),
  );
}

/**
 * Whether a bed can be allocated (F2.3): it exists in the transaction's organisation, is ready,
 * is not archived and its property is not archived. False for blocked, maintenance, cleaning
 * and archived beds and for every bed of an archived property. Feature 4's hold and assign
 * call this inside their own `withTenant` transaction and refuse when it is false; whether the
 * bed is free in time is the exclusion constraint's job, not this function's.
 */
export async function bedAllocatable(tx: Transaction, bedId: string): Promise<boolean> {
  const [row] = await tx
    .select({ condition: beds.condition, archivedAt: beds.archivedAt, status: properties.status })
    .from(beds)
    .innerJoin(
      properties,
      and(eq(properties.id, beds.propertyId), eq(properties.orgId, beds.orgId)),
    )
    .where(eq(beds.id, bedId));
  return (
    row !== undefined &&
    row.condition === "ready" &&
    row.archivedAt === null &&
    row.status === "active"
  );
}
