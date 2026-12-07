import "server-only";
import { PLAN_LIMIT_HINT } from "@/lib/plan-limit";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { subscriptionFor, usage } from "./service";

/**
 * Checks a write against the plan's quotas, atomically (F17.1, AC3): locks the organisation's
 * subscription row `FOR UPDATE`, counts the usage inside the same transaction and throws
 * `PLAN_LIMIT_PROPERTIES` / `PLAN_LIMIT_BEDS` when the write would exceed the plan. The lock
 * serialises quota-checked writes of one organisation (and of no other), so two concurrent
 * writes can't both take the last slot; it is held until the caller's transaction ends, so call
 * this right before inserting. Always take it last among a write's locks (after property and
 * room locks), so lock order is the same everywhere.
 *
 * `properties` / `beds` are how many the write adds. Archived beds, and beds of archived
 * properties, don't count.
 */
export async function assertQuota(
  tx: Transaction,
  orgId: string,
  adding: { properties?: number; beds?: number },
): Promise<void> {
  const subscription = await subscriptionFor(tx, orgId, "update");
  if (!subscription) throw new Error("organisation has no subscription");
  const used = await usage(tx, orgId);
  const { plan } = subscription;
  if (adding.properties && used.properties + adding.properties > plan.maxProperties) {
    throw new AppError(
      "PLAN_LIMIT_PROPERTIES",
      `Your ${plan.name} plan allows ${plan.maxProperties} ${
        plan.maxProperties === 1 ? "property" : "properties"
      } and you already have ${used.properties}. ${PLAN_LIMIT_HINT}`,
    );
  }
  if (adding.beds && used.beds + adding.beds > plan.maxBeds) {
    const left = Math.max(0, plan.maxBeds - used.beds);
    throw new AppError(
      "PLAN_LIMIT_BEDS",
      `Your ${plan.name} plan allows ${plan.maxBeds} beds and you already have ${used.beds}` +
        ` (${left} left, this adds ${adding.beds}). ${PLAN_LIMIT_HINT}`,
    );
  }
}
