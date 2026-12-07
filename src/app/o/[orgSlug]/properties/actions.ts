"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  addBeds,
  addBedsSchema,
  archiveBed,
  archiveBedSchema,
  archiveProperty,
  archivePropertySchema,
  createProperty,
  createPropertySchema,
  createRoom,
  createRoomSchema,
  setBedCondition,
  setBedConditionSchema,
  setRateCard,
  setRateCardSchema,
  updateProperty,
  updatePropertySchema,
  upsertBlock,
  upsertBlockSchema,
  upsertFloor,
  upsertFloorSchema,
  upsertRoomType,
  upsertRoomTypeSchema,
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

const roomType = action(upsertRoomTypeSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  upsertRoomType(await getCtx(orgSlug), input),
);

const rate = action(setRateCardSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  setRateCard(await getCtx(orgSlug), input),
);

const room = action(createRoomSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const { roomId } = await createRoom(await getCtx(orgSlug), input);
  return { roomId };
});

const beds = action(addBedsSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  addBeds(await getCtx(orgSlug), input),
);

const bedArchive = action(archiveBedSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  archiveBed(await getCtx(orgSlug), input),
);

/** `upsertRoomType` (`inventory.manage`): add or change; errors `NAME_TAKEN`. */
export async function upsertRoomTypeAction(
  input: unknown,
): Promise<Result<{ roomTypeId: string }>> {
  return roomType(input);
}

/** `setRateCard` (`inventory.manage`): errors `RATE_DATE_TAKEN`. */
export async function setRateCardAction(input: unknown): Promise<Result<{ rateCardId: string }>> {
  return rate(input);
}

/** `createRoom` with its beds in one transaction: errors `ROOM_NUMBER_TAKEN`, `BED_CODE_TAKEN`. */
export async function createRoomAction(input: unknown): Promise<Result<{ roomId: string }>> {
  return room(input);
}

/** `addBeds`: over the type's capacity needs `confirmOverCapacity`; error `BED_CODE_TAKEN`. */
export async function addBedsAction(input: unknown): Promise<Result<{ bedIds: string[] }>> {
  return beds(input);
}

/** `archiveBed`: needs a reason; error `BED_OCCUPIED`. */
export async function archiveBedAction(input: unknown): Promise<Result<{ bedId: string }>> {
  return bedArchive(input);
}

const condition = action(setBedConditionSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  setBedCondition(await getCtx(orgSlug), input),
);

/** `setBedCondition` (`inventory.condition`): needs a reason; error `BED_OCCUPIED` when blocking. */
export async function setBedConditionAction(
  input: unknown,
): Promise<Result<{ bedId: string; condition: string; changed: boolean }>> {
  return condition(input);
}
