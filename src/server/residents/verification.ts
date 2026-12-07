import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { residents } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { authorizeStaff, idField, loadResident, type ResidentDeps } from "./common";

/*
 * Verification of a resident's identity (F4.2): `pending` → `verified` or `rejected` (a reason is
 * required to reject), by `resident.verify` (owner and admin). Going back to `pending` is not an
 * action: a rejected resident's new ID upload does that (documents.ts).
 */

const REASON_MAX = 500;

export const setVerificationStatusSchema = z
  .strictObject({
    residentId: idField,
    status: z.enum(["verified", "rejected"], { error: "Choose verify or reject." }),
    reason: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().max(REASON_MAX, `Use at most ${REASON_MAX} characters.`).optional(),
    ),
  })
  .refine((input) => input.status !== "rejected" || input.reason !== undefined, {
    path: ["reason"],
    error: "Give a reason for rejecting.",
  });

/**
 * `setVerificationStatus` (`resident.verify`, AC6): owner and admin only (a warden or accountant
 * is `FORBIDDEN`, a resident cannot verify themselves). Rejecting needs a reason. Audited as
 * `resident.verification_changed` with the status before and after, and the reason. Setting the
 * status a resident already has changes and records nothing.
 */
export async function setVerificationStatus(
  ctx: Parameters<typeof authorizeStaff>[0],
  rawInput: z.input<typeof setVerificationStatusSchema>,
  deps: ResidentDeps = {},
): Promise<{ residentId: string; status: "verified" | "rejected"; changed: boolean }> {
  authorizeStaff(ctx, "resident.verify");
  const input = setVerificationStatusSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const before = await loadResident(tx, ctx, "resident.verify", input.residentId, "update");
      const reason = input.status === "rejected" ? (input.reason ?? null) : null;
      if (before.verificationStatus === input.status && before.verificationReason === reason) {
        return { residentId: before.id, status: input.status, changed: false };
      }
      if (input.status === "rejected" && reason === null) {
        throw new AppError("VALIDATION_FAILED", "Give a reason for rejecting.", {
          reason: ["Give a reason for rejecting."],
        });
      }
      await tx
        .update(residents)
        .set({
          verificationStatus: input.status,
          verificationReason: reason,
          updatedAt: new Date(),
        })
        .where(and(eq(residents.id, before.id), eq(residents.orgId, ctx.orgId)));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "resident.verification_changed",
        entity: { type: "resident", id: before.id },
        propertyId: before.preferredPropertyId,
        reason,
        before: { verificationStatus: before.verificationStatus },
        after: { verificationStatus: input.status },
      });
      return { residentId: before.id, status: input.status, changed: true };
    },
    deps.database ?? db(),
  );
}
