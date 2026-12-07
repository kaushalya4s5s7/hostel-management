"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  archiveProperty,
  archivePropertySchema,
  createProperty,
  createPropertySchema,
  updateProperty,
  updatePropertySchema,
  upsertBlock,
  upsertBlockSchema,
  upsertFloor,
  upsertFloorSchema,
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

const archive = action(archivePropertySchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  archiveProperty(await getCtx(orgSlug), input),
);

const block = action(upsertBlockSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  upsertBlock(await getCtx(orgSlug), input),
);

const floor = action(upsertFloorSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  upsertFloor(await getCtx(orgSlug), input),
);

/** `archiveProperty`: errors `HAS_ACTIVE_STAYS`, `INVALID_TRANSITION`, `NOT_FOUND`. */
export async function archivePropertyAction(
  input: unknown,
): Promise<Result<{ propertyId: string }>> {
  return archive(input);
}

/** `upsertBlock` (`inventory.manage`): add or rename; errors `NAME_TAKEN`. */
export async function upsertBlockAction(input: unknown): Promise<Result<{ blockId: string }>> {
  return block(input);
}

/** `upsertFloor` (`inventory.manage`): add or change; errors `NAME_TAKEN`. */
export async function upsertFloorAction(input: unknown): Promise<Result<{ floorId: string }>> {
  return floor(input);
}
