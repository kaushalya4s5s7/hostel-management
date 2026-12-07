"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import {
  confirmProofUpload,
  requestProofUpload,
  startOnlinePayment,
  submitPaymentClaim,
  type ProofUpload,
  type StartedOnlinePayment,
  type SubmittedClaim,
} from "@/server/payments";

const anyInput = z.looseObject({});

const start = action(anyInput, async (input) =>
  startOnlinePayment(await getPortalCtx(), input as never),
);

/**
 * `startOnlinePayment` (`payment.record` ◐): the resident pays some or all of their open
 * invoices through the provider. Returns the checkout URL for the client to navigate to. Errors
 * `NOTHING_DUE`, `PROVIDER_UNAVAILABLE`, `VALIDATION_FAILED`, `FORBIDDEN` (staff), `ORG_READ_ONLY`.
 */
export async function startOnlinePaymentAction(
  input: unknown,
): Promise<Result<StartedOnlinePayment>> {
  return start(input);
}

const requestProof = action(anyInput, async (input) =>
  requestProofUpload(await getPortalCtx(), input as never),
);

/**
 * `requestProofUpload` (`payment.record` ◐): a presigned upload for a proof of a payment made
 * another way. Errors `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function requestProofUploadAction(input: unknown): Promise<Result<ProofUpload>> {
  return requestProof(input);
}

const confirmProof = action(anyInput, async (input) =>
  confirmProofUpload(await getPortalCtx(), input as never),
);

/** `confirmProofUpload`: checks the uploaded proof. Errors `UPLOAD_MISSING`, `UPLOAD_MISMATCH`. */
export async function confirmProofUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; status: string }>> {
  return confirmProof(input);
}

const claim = action(anyInput, async (input) =>
  submitPaymentClaim(await getPortalCtx(), input as never),
);

/**
 * `submitPaymentClaim` (`payment.record` ◐): reports a payment made another way, with the proof.
 * Errors `TOO_MANY_CLAIMS`, `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function submitPaymentClaimAction(input: unknown): Promise<Result<SubmittedClaim>> {
  return claim(input);
}
