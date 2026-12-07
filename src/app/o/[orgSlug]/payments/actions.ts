"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  matchProviderSettlement,
  previewAllocation,
  recordOfflinePayment,
  reversePayment,
  reviewPaymentProof,
  syncProviderSettlements,
  type AllocationPreview,
  type MatchedSettlement,
  type RecordedPayment,
  type ReversedPayment,
  type ReviewedClaim,
  type SyncedSettlements,
} from "@/server/payments";

/*
 * Payments actions (doc 03 §3.3). Each resolves the context from the organisation slug first;
 * the service authorises, scopes and audits. The inputs are checked by the service's own schema
 * (its field errors come back to the form).
 */

const anyInput = z.looseObject({ orgSlug: z.string().max(64) });

const record = action(anyInput, async ({ orgSlug, ...input }) =>
  recordOfflinePayment(await getCtx(orgSlug), input as never),
);

/**
 * `recordOfflinePayment` (`payment.record`): staff record cash, a bank transfer or an offline
 * UPI payment. Errors `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`. A retry
 * with the same idempotency key returns the first payment.
 */
export async function recordOfflinePaymentAction(input: unknown): Promise<Result<RecordedPayment>> {
  return record(input);
}

const preview = action(anyInput, async ({ orgSlug, ...input }) =>
  previewAllocation(await getCtx(orgSlug), input as never),
);

/**
 * `previewAllocation` (`payment.record`): the resident's open invoices in a property and how an
 * amount would be applied. Writes nothing. Errors `NOT_FOUND`, `FORBIDDEN`.
 */
export async function previewAllocationAction(input: unknown): Promise<Result<AllocationPreview>> {
  return preview(input);
}

const reverse = action(anyInput, async ({ orgSlug, ...input }) =>
  reversePayment(await getCtx(orgSlug), input as never),
);

/**
 * `reversePayment` (`payment.reverse`): reverses a succeeded offline payment with a reason.
 * Errors `ALREADY_REVERSED`, `INVALID_TRANSITION` (an online payment), `VALIDATION_FAILED`,
 * `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function reversePaymentAction(input: unknown): Promise<Result<ReversedPayment>> {
  return reverse(input);
}

const review = action(anyInput, async ({ orgSlug, ...input }) =>
  reviewPaymentProof(await getCtx(orgSlug), input as never),
);

/**
 * `reviewPaymentProof` (`payment.record`): accepts or rejects a resident's payment claim (a note
 * is required to reject). Errors `INVALID_TRANSITION` (already reviewed), `VALIDATION_FAILED`,
 * `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function reviewPaymentProofAction(input: unknown): Promise<Result<ReviewedClaim>> {
  return review(input);
}

const sync = action(anyInput, async ({ orgSlug, ...input }) =>
  syncProviderSettlements(await getCtx(orgSlug), input as never),
);

/**
 * `syncProviderSettlements` (`reconciliation.manage`): fetches the provider's settlements for a
 * range of at most 31 days and matches them. Errors `VALIDATION_FAILED`, `PROVIDER_UNAVAILABLE`,
 * `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function syncProviderSettlementsAction(
  input: unknown,
): Promise<Result<SyncedSettlements>> {
  return sync(input);
}

const match = action(anyInput, async ({ orgSlug, ...input }) =>
  matchProviderSettlement(await getCtx(orgSlug), input as never),
);

/**
 * `matchProviderSettlement` (`reconciliation.manage`): links a settlement to an online payment.
 * Errors `ALREADY_MATCHED`, `SETTLEMENT_AMOUNT_MISMATCH`, `INVALID_TRANSITION`, `NOT_FOUND`,
 * `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function matchProviderSettlementAction(
  input: unknown,
): Promise<Result<MatchedSettlement>> {
  return match(input);
}
