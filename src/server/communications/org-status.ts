import "server-only";
import { eq } from "drizzle-orm";
import { subscriptions } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { effectiveStatus, type EffectiveStatus } from "../subscriptions/status";

/**
 * The organisation's effective subscription status for a job (as `billing/latefee.ts` reads it):
 * computed from the stored row and the job's clock. An organisation without a subscription row
 * is treated as active. Read inside the job's own tenant transaction.
 */
export async function organisationStatus(
  tx: Transaction,
  orgId: string,
  now: Date,
  graceDays: number,
): Promise<EffectiveStatus> {
  const [subscription] = await tx
    .select({
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
    })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId));
  return subscription ? effectiveStatus(subscription, now, graceDays).status : "active";
}
