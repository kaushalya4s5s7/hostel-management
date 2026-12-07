"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  createResident,
  createResidentSchema,
  updateResident,
  updateResidentSchema,
} from "@/server/residents";

/*
 * Resident actions (doc 03 §3.3, `resident.manage`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const create = action(createResidentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  createResident(await getCtx(orgSlug), input),
);

const update = action(updateResidentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  updateResident(await getCtx(orgSlug), input),
);

/** `createResident`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND` (preferred property). */
export async function createResidentAction(
  input: unknown,
): Promise<Result<{ residentId: string }>> {
  return create(input);
}

/** `updateResident`: errors `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`. */
export async function updateResidentAction(
  input: unknown,
): Promise<Result<{ residentId: string }>> {
  return update(input);
}
