"use server";

import { action, type Result } from "@/server/errors";
import { getPlatformCtx } from "@/server/identity";
import {
  changePlan,
  changePlanSchema,
  extendTrial,
  extendTrialSchema,
  recordRenewal,
  recordRenewalSchema,
  setSubscriptionStatus,
  setSubscriptionStatusSchema,
} from "@/server/platform";

/*
 * The platform console's actions (doc 03 §3.3, `platform.manage`). Each resolves the operator's
 * context first; the service authorises (FORBIDDEN without the permission), changes the target
 * organisation's subscription and audits it there.
 */

const change = action(changePlanSchema, async (input) => changePlan(await getPlatformCtx(), input));
const extend = action(extendTrialSchema, async (input) =>
  extendTrial(await getPlatformCtx(), input),
);
const renew = action(recordRenewalSchema, async (input) =>
  recordRenewal(await getPlatformCtx(), input),
);
const setStatus = action(setSubscriptionStatusSchema, async (input) =>
  setSubscriptionStatus(await getPlatformCtx(), input),
);

/** `changePlan`: errors `PLAN_BELOW_USAGE`, `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_FAILED`. */
export async function changePlanAction(input: unknown): Promise<Result<{ planCode: string }>> {
  return change(input);
}

/** `extendTrial` (1 to 30 days): errors `INVALID_TRANSITION`, `NOT_FOUND`, `FORBIDDEN`. */
export async function extendTrialAction(input: unknown): Promise<Result<{ trialEndsAt: Date }>> {
  return extend(input);
}

/** `recordRenewal`: errors `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_FAILED`. */
export async function recordRenewalAction(
  input: unknown,
): Promise<Result<{ currentPeriodEnd: Date }>> {
  return renew(input);
}

/** `setSubscriptionStatus` (with a reason): errors `NOT_FOUND`, `FORBIDDEN`. */
export async function setSubscriptionStatusAction(
  input: unknown,
): Promise<Result<{ status: string }>> {
  return setStatus(input);
}
