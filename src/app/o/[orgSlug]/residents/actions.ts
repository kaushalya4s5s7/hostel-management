"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  confirmUpload,
  confirmUploadSchema,
  createResident,
  createResidentSchema,
  inviteResident,
  inviteResidentSchema,
  PossibleDuplicateError,
  requestUpload,
  requestUploadSchema,
  setVerificationStatus,
  type UploadTicket,
  type DuplicateCandidate,
  updateResident,
  updateResidentSchema,
} from "@/server/residents";

/*
 * Resident actions (doc 03 §3.3, `resident.manage`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

/** A duplicate is data for the form, not a failure of the service: see createResidentAction. */
const create = action(createResidentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  try {
    return await createResident(await getCtx(orgSlug), input);
  } catch (error) {
    if (error instanceof PossibleDuplicateError) {
      return { duplicate: { message: error.message, candidates: error.candidates } };
    }
    throw error;
  }
});

const update = action(updateResidentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  updateResident(await getCtx(orgSlug), input),
);

export type CreateResidentResult =
  | Result<{ residentId: string }>
  | {
      ok: false;
      error: { code: "POSSIBLE_DUPLICATE"; message: string; candidates: DuplicateCandidate[] };
    };

/**
 * `createResident`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND` (preferred property)
 * and `POSSIBLE_DUPLICATE` with the candidates (resend with `confirmDuplicate: true`).
 */
export async function createResidentAction(input: unknown): Promise<CreateResidentResult> {
  const result = await create(input);
  if (!result.ok) return result;
  if ("duplicate" in result.data) {
    return { ok: false, error: { code: "POSSIBLE_DUPLICATE", ...result.data.duplicate } };
  }
  return { ok: true, data: result.data };
}

/** `updateResident`: errors `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`. */
export async function updateResidentAction(
  input: unknown,
): Promise<Result<{ residentId: string }>> {
  return update(input);
}

const upload = action(requestUploadSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  requestUpload(await getCtx(orgSlug), input),
);

const confirm = action(confirmUploadSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  confirmUpload(await getCtx(orgSlug), input),
);

const verify = action(
  // The refinement of the service schema is applied by the service; the shape is enough here.
  z.strictObject({
    orgSlug,
    residentId: z.string().max(64),
    status: z.enum(["verified", "rejected"]),
    reason: z.string().max(500).optional(),
  }),
  async ({ orgSlug, ...input }) => setVerificationStatus(await getCtx(orgSlug), input),
);

/** `requestUpload` (`resident.manage`): errors `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`. */
export async function requestUploadAction(input: unknown): Promise<Result<UploadTicket>> {
  return upload(input);
}

/** `confirmUpload`: errors `UPLOAD_MISSING`, `UPLOAD_MISMATCH`; idempotent. */
export async function confirmUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; status: string }>> {
  return confirm(input);
}

/** `setVerificationStatus` (`resident.verify`): rejecting needs a reason. */
export async function setVerificationStatusAction(
  input: unknown,
): Promise<Result<{ residentId: string; status: "verified" | "rejected"; changed: boolean }>> {
  return verify(input);
}

const invite = action(inviteResidentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  inviteResident(await getCtx(orgSlug), input),
);

/** `inviteResident` (`resident.manage`): errors `NO_CONTACT`, `ALREADY_MEMBER`, `CONFLICT`. */
export async function inviteResidentAction(
  input: unknown,
): Promise<Result<{ residentId: string; mailed: boolean; resent: boolean }>> {
  return invite(input);
}
