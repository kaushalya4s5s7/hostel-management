"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  createResident,
  createResidentSchema,
  PossibleDuplicateError,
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
