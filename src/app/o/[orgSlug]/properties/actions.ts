"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  createProperty,
  createPropertySchema,
  updateProperty,
  updatePropertySchema,
} from "@/server/inventory";

/*
 * Property actions (doc 03 §3.3, `property.manage`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const create = action(createPropertySchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  createProperty(await getCtx(orgSlug), input),
);

const update = action(updatePropertySchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  updateProperty(await getCtx(orgSlug), input),
);

/** `createProperty`: errors `CODE_TAKEN`, `VALIDATION_FAILED`, `FORBIDDEN`. */
export async function createPropertyAction(
  input: unknown,
): Promise<Result<{ propertyId: string }>> {
  return create(input);
}

/** `updateProperty`: errors `CODE_TAKEN`, `NOT_FOUND`, `INVALID_TRANSITION`. */
export async function updatePropertyAction(
  input: unknown,
): Promise<Result<{ propertyId: string }>> {
  return update(input);
}
