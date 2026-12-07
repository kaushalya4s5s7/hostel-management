import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { reasonField } from "../inventory/common";
import { idField, loadStay, periodStart, type AllocationDeps } from "./common";

/** `cancelAllocation`'s input: the stay (or hold) and why. */
export const cancelAllocationSchema = z.strictObject({ stayId: idField, reason: reasonField });

/**
 * `cancelAllocation` (`allocation.manage`, AC8): cancels a live hold or an expected arrival with
 * a required reason. The bed is free at once; the record stays as `cancelled` with the reason,
 * who and when (a no-show is auditable and in the resident's history). A checked-in stay →
 * `ALREADY_CHECKED_IN` (that is a checkout); one already cancelled, expired, ended, or a hold
 * past its expiry → `INVALID_TRANSITION`. Audited as `stay.cancelled`.
 */
export async function cancelAllocation(
  ctx: AuthzCtx,
  rawInput: z.input<typeof cancelAllocationSchema>,
  deps: AllocationDeps = {},
): Promise<{ stayId: string }> {
  const input = cancelAllocationSchema.parse(rawInput);
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const now = clock.now();
      const stay = await loadStay(tx, ctx, "allocation.manage", input.stayId, "update");
      if (stay.status !== "active") {
        throw new AppError(
          "INVALID_TRANSITION",
          `This ${stay.kind === "hold" ? "hold" : "arrival"} is already ${stay.status}.`,
        );
      }
      if (stay.kind === "stay" && stay.checkedInAt !== null) {
        throw new AppError(
          "ALREADY_CHECKED_IN",
          "This resident has already checked in. End the stay with a checkout instead.",
        );
      }
      if (stay.kind === "hold" && stay.holdExpiresAt! <= now) {
        throw new AppError("INVALID_TRANSITION", "This hold has already expired.");
      }
      await tx
        .update(stays)
        .set({
          status: "cancelled",
          cancelReason: input.reason,
          cancelledAt: now,
          cancelledBy: ctx.userId,
          updatedAt: now,
        })
        .where(eq(stays.id, stay.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "stay.cancelled",
        entity: { type: "stay", id: stay.id },
        propertyId: stay.propertyId,
        reason: input.reason,
        before: { kind: stay.kind, status: stay.status },
        after: {
          status: "cancelled",
          residentId: stay.residentId,
          bedId: stay.bedId,
          startDate: periodStart(stay.period),
        },
      });
      return { stayId: stay.id };
    },
    deps.database ?? db(),
  );
}
