import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { billingSettings } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { assertPropertyWritable } from "../inventory/common";
import { clockOf, idField, type BillingDeps } from "./common";

/**
 * `setBillingSettings` input: the month quarterly, semester and annual periods count from
 * (spec F7.1, A87). Anything but a whole month 1 to 12 is `VALIDATION_FAILED`.
 */
export const setBillingSettingsSchema = z.strictObject({
  propertyId: idField,
  cycleStartMonth: z
    .number({ error: "Pick a month." })
    .int("Pick a month from 1 to 12.")
    .min(1, "Pick a month from 1 to 12.")
    .max(12, "Pick a month from 1 to 12."),
});

export interface BillingSettingsChange {
  propertyId: string;
  cycleStartMonth: number;
  changed: boolean;
}

/**
 * `setBillingSettings` (`billing.configure`, AC11): sets the property's cycle start month. A
 * change applies to runs started after it (periods are computed at run time, issued invoices
 * keep theirs) and is audited `billing_settings.updated` with the month before and after. Asking
 * for the month already in force changes and audits nothing. An archived property is
 * `INVALID_TRANSITION`; one outside the caller's scope `NOT_FOUND`.
 */
export async function setBillingSettings(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setBillingSettingsSchema>,
  deps: BillingDeps = {},
): Promise<BillingSettingsChange> {
  const input = setBillingSettingsSchema.parse(rawInput);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      await assertPropertyWritable(tx, ctx, "billing.configure", input.propertyId);
      const [current] = await tx
        .select()
        .from(billingSettings)
        .where(eq(billingSettings.propertyId, input.propertyId))
        .for("update");
      const before = current?.cycleStartMonth ?? 1;
      if (before === input.cycleStartMonth) {
        return { propertyId: input.propertyId, cycleStartMonth: before, changed: false };
      }
      await tx
        .insert(billingSettings)
        .values({
          propertyId: input.propertyId,
          orgId: ctx.orgId,
          cycleStartMonth: input.cycleStartMonth,
          updatedBy: ctx.userId,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: billingSettings.propertyId,
          set: {
            cycleStartMonth: input.cycleStartMonth,
            updatedBy: ctx.userId,
            updatedAt: now,
          },
        });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "billing_settings.updated",
        entity: { type: "billing_settings", id: input.propertyId },
        propertyId: input.propertyId,
        before: { cycleStartMonth: before },
        after: { cycleStartMonth: input.cycleStartMonth },
      });
      return {
        propertyId: input.propertyId,
        cycleStartMonth: input.cycleStartMonth,
        changed: true,
      };
    },
    deps.database ?? db(),
  );
}
