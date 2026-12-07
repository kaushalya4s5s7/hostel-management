import "server-only";
import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { defaultBedCodes } from "@/lib/bed-codes";
import { paiseToRupees, rupeesToPaise } from "@/lib/money";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { beds, blocks, floors, rateCards, roomTypes, rooms } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { assertQuota } from "../subscriptions/quota";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import {
  assertPropertyWritable,
  authorizeProperty,
  idField,
  loadBed,
  loadProperty,
  maxBedsPerRoom,
  notFound,
  reasonField,
  uniqueViolation,
  UUID,
  type InventoryDeps,
} from "./common";
import { bedState, type BedState } from "@/lib/bed-state";
import { staysByBed } from "./stays";

/*
 * Room types, rate cards, rooms and beds (F2.1, spec "F2.1"). Reads need `property.view`,
 * writes `inventory.manage` on a writable property. Duplicates are decided by the unique
 * constraints (`*_TAKEN`), outside the transaction that failed, so a failed create leaves
 * nothing behind (AC6).
 */

const ROOM_TYPE_TAKEN = "This property already has a room type with that name.";
const ROOM_NUMBER_TAKEN = "This property already has a room with that number.";
const BED_CODE_TAKEN = "A bed in this property already uses that code.";
const RATE_DATE_TAKEN = "This room type already has a rate that starts on that date.";

function fieldError(code: "VALIDATION_FAILED", field: string, message: string): AppError {
  return new AppError(code, message, { [field]: [message] });
}

// ---------------------------------------------------------------------------------------------
// Room types
// ---------------------------------------------------------------------------------------------

export const upsertRoomTypeSchema = z.strictObject({
  propertyId: idField,
  roomTypeId: idField.optional(),
  name: z
    .string({ error: "Enter a name." })
    .trim()
    .min(1, "Enter a name.")
    .max(60, "Use at most 60 characters."),
  capacity: z
    .number({ error: "Enter the capacity." })
    .int("Use a whole number.")
    .min(1, "Use 1 or more.")
    .max(20, "Use 20 or less."),
  amenities: z
    .array(z.string().trim().min(1).max(30, "Use at most 30 characters per tag."))
    .max(10, "Use at most 10 amenities.")
    .default([]),
});

export interface RoomTypeView {
  id: string;
  name: string;
  capacity: number;
  amenities: string[];
  /** The latest card on or before today in the property's time zone, if any. */
  currentRate: RateCardView | null;
  /** Every card, newest first. */
  rates: RateCardView[];
}

export interface RateCardView {
  id: string;
  effectiveFrom: string;
  monthlyRupees: number;
  depositRupees: number;
  monthlyPaise: number;
  depositPaise: number;
}

function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Create a room type, or change the one named by `roomTypeId` (`room_type.created/updated`). */
export async function upsertRoomType(
  ctx: AuthzCtx,
  rawInput: z.input<typeof upsertRoomTypeSchema>,
  deps: InventoryDeps = {},
): Promise<{ roomTypeId: string }> {
  const input = upsertRoomTypeSchema.parse(rawInput);
  authorizeProperty(ctx, "inventory.manage", input.propertyId);
  if (input.roomTypeId !== undefined && !UUID.test(input.roomTypeId)) throw notFound();
  if (input.capacity > maxBedsPerRoom(deps)) {
    throw fieldError("VALIDATION_FAILED", "capacity", `Use ${maxBedsPerRoom(deps)} or less.`);
  }
  const values = {
    name: input.name,
    capacity: input.capacity,
    amenities: uniqueTags(input.amenities),
  };
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertPropertyWritable(tx, ctx, "inventory.manage", input.propertyId);
        const actor = { userId: ctx.userId, role: ctx.role };
        if (input.roomTypeId === undefined) {
          const row = await createRoomTypeIn(tx, actorOf(ctx), input.propertyId, values);
          return { roomTypeId: row!.id };
        }
        const [before] = await tx
          .select({
            name: roomTypes.name,
            capacity: roomTypes.capacity,
            amenities: roomTypes.amenities,
          })
          .from(roomTypes)
          .where(
            and(eq(roomTypes.id, input.roomTypeId), eq(roomTypes.propertyId, input.propertyId)),
          );
        if (!before) throw notFound();
        await tx.update(roomTypes).set(values).where(eq(roomTypes.id, input.roomTypeId));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor,
          action: "room_type.updated",
          entity: { type: "room_type", id: input.roomTypeId },
          propertyId: input.propertyId,
          before,
          after: values,
        });
        return { roomTypeId: input.roomTypeId };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    if (uniqueViolation(error) === "room_types_property_name_key") {
      throw new AppError("NAME_TAKEN", ROOM_TYPE_TAKEN, { name: [ROOM_TYPE_TAKEN] });
    }
    throw error;
  }
}

/**
 * The create branch of `upsertRoomType` on a caller's transaction: the row and its
 * `room_type.created` audit row. The name's uniqueness is the database's (`room_types_property_name_key`).
 */
export async function createRoomTypeIn(
  tx: Transaction,
  actor: InventoryActor,
  propertyId: string,
  values: { name: string; capacity: number; amenities: string[] },
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(roomTypes)
    .values({ orgId: actor.orgId, propertyId, ...values })
    .returning({ id: roomTypes.id });
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: "room_type.created",
    entity: { type: "room_type", id: row!.id },
    propertyId,
    after: { ...values, ...extra },
  });
  return { id: row!.id };
}

// ---------------------------------------------------------------------------------------------
// Rate cards
// ---------------------------------------------------------------------------------------------

const rupees = (what: string) =>
  z
    .number({ error: `Enter the ${what} in rupees.` })
    .min(0, `The ${what} can't be negative.`)
    .max(10_000_000, "Use ₹1,00,00,000 or less.");

export const setRateCardSchema = z.strictObject({
  propertyId: idField,
  roomTypeId: idField,
  monthlyRupees: rupees("monthly rent"),
  depositRupees: rupees("deposit"),
  effectiveFrom: z.iso.date({ error: "Enter a date." }),
});

/**
 * A rate card: monthly rent and deposit (rupees in, paise stored) from a date. A second card
 * for the same room type and date → `RATE_DATE_TAKEN` (the unique constraint). Audited
 * `rate_card.created`.
 */
export async function setRateCard(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setRateCardSchema>,
  deps: InventoryDeps = {},
): Promise<{ rateCardId: string }> {
  const input = setRateCardSchema.parse(rawInput);
  authorizeProperty(ctx, "inventory.manage", input.propertyId);
  if (!UUID.test(input.roomTypeId)) throw notFound();
  const values = {
    monthlyPaise: rupeesToPaise(input.monthlyRupees),
    depositPaise: rupeesToPaise(input.depositRupees),
    effectiveFrom: input.effectiveFrom,
  };
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertPropertyWritable(tx, ctx, "inventory.manage", input.propertyId);
        const [type] = await tx
          .select({ id: roomTypes.id })
          .from(roomTypes)
          .where(
            and(eq(roomTypes.id, input.roomTypeId), eq(roomTypes.propertyId, input.propertyId)),
          );
        if (!type) throw notFound();
        const row = await createRateCardIn(tx, actorOf(ctx), input.propertyId, {
          roomTypeId: input.roomTypeId,
          ...values,
        });
        return { rateCardId: row.id };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    if (uniqueViolation(error) === "rate_cards_type_date_key") {
      throw new AppError("RATE_DATE_TAKEN", RATE_DATE_TAKEN, {
        effectiveFrom: [RATE_DATE_TAKEN],
      });
    }
    throw error;
  }
}

/** A rate card on a caller's transaction: the row and its `rate_card.created` audit row. */
export async function createRateCardIn(
  tx: Transaction,
  actor: InventoryActor,
  propertyId: string,
  values: {
    roomTypeId: string;
    monthlyPaise: number;
    depositPaise: number;
    effectiveFrom: string;
  },
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(rateCards)
    .values({ orgId: actor.orgId, ...values })
    .returning({ id: rateCards.id });
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: "rate_card.created",
    entity: { type: "rate_card", id: row!.id },
    propertyId,
    after: { ...values, ...extra },
  });
  return { id: row!.id };
}

function rateView(row: {
  id: string;
  effectiveFrom: string;
  monthlyPaise: number;
  depositPaise: number;
}): RateCardView {
  return {
    ...row,
    monthlyRupees: paiseToRupees(row.monthlyPaise),
    depositRupees: paiseToRupees(row.depositPaise),
  };
}

/**
 * The rate of a room type today: the latest card on or before today, where today is the date
 * in the property's time zone through the clock (ADR-018); null before the first card.
 */
export async function currentRateIn(
  tx: Transaction,
  roomTypeId: string,
  today: string,
): Promise<RateCardView | null> {
  const [row] = await tx
    .select({
      id: rateCards.id,
      effectiveFrom: rateCards.effectiveFrom,
      monthlyPaise: rateCards.monthlyPaise,
      depositPaise: rateCards.depositPaise,
    })
    .from(rateCards)
    .where(and(eq(rateCards.roomTypeId, roomTypeId), lte(rateCards.effectiveFrom, today)))
    .orderBy(desc(rateCards.effectiveFrom))
    .limit(1);
  return row ? rateView(row) : null;
}

/** `currentRate(roomTypeId)` for a property in the caller's scope (`property.view`). */
export async function currentRate(
  ctx: AuthzCtx,
  rawInput: { propertyId: string; roomTypeId: string },
  deps: InventoryDeps = {},
): Promise<RateCardView | null> {
  const { propertyId, roomTypeId } = z
    .strictObject({ propertyId: idField, roomTypeId: idField })
    .parse(rawInput);
  authorizeProperty(ctx, "property.view", propertyId);
  if (!UUID.test(roomTypeId)) throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      const property = await loadProperty(tx, ctx, "property.view", propertyId);
      const [type] = await tx
        .select({ id: roomTypes.id })
        .from(roomTypes)
        .where(and(eq(roomTypes.id, roomTypeId), eq(roomTypes.propertyId, propertyId)));
      if (!type) throw notFound();
      const today = propertyDate((deps.clock ?? systemClock).now(), property.timezone);
      return currentRateIn(tx, roomTypeId, today);
    },
    deps.database ?? db(),
  );
}

/** The room types of a property with their current rate and rate history. */
export async function listRoomTypes(
  ctx: AuthzCtx,
  rawInput: { propertyId: string },
  deps: InventoryDeps = {},
): Promise<RoomTypeView[]> {
  const { propertyId } = z.strictObject({ propertyId: idField }).parse(rawInput);
  authorizeProperty(ctx, "property.view", propertyId);
  return withTenant(
    ctx,
    async (tx) => {
      const property = await loadProperty(tx, ctx, "property.view", propertyId);
      const today = propertyDate((deps.clock ?? systemClock).now(), property.timezone);
      const types = await tx
        .select()
        .from(roomTypes)
        .where(eq(roomTypes.propertyId, propertyId))
        .orderBy(asc(roomTypes.name));
      const cards =
        types.length === 0
          ? []
          : await tx
              .select({
                id: rateCards.id,
                roomTypeId: rateCards.roomTypeId,
                effectiveFrom: rateCards.effectiveFrom,
                monthlyPaise: rateCards.monthlyPaise,
                depositPaise: rateCards.depositPaise,
              })
              .from(rateCards)
              .where(
                inArray(
                  rateCards.roomTypeId,
                  types.map((type) => type.id),
                ),
              )
              .orderBy(desc(rateCards.effectiveFrom));
      return types.map((type) => {
        const rates = cards.filter((card) => card.roomTypeId === type.id).map(rateView);
        return {
          id: type.id,
          name: type.name,
          capacity: type.capacity,
          amenities: type.amenities,
          currentRate: rates.find((rate) => rate.effectiveFrom <= today) ?? null,
          rates,
        };
      });
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------
// Rooms and beds
// ---------------------------------------------------------------------------------------------

const codeField = z
  .string({ error: "Enter a bed code." })
  .trim()
  .min(1, "Enter a bed code.")
  .max(30, "Use at most 30 characters.");

export const createRoomSchema = z.strictObject({
  propertyId: idField,
  number: z
    .string({ error: "Enter a room number." })
    .trim()
    .min(1, "Enter a room number.")
    .max(20, "Use at most 20 characters."),
  roomTypeId: idField,
  blockId: idField.nullish(),
  floorId: idField.nullish(),
  accessible: z.boolean().default(false),
  /** Defaults to `<number>-A` … up to the type's capacity. */
  bedCodes: z.array(codeField).max(20, "Use at most 20 beds.").optional(),
  /** Needed when the beds exceed the type's capacity. */
  confirmOverCapacity: z.boolean().default(false),
});

export const addBedsSchema = z.strictObject({
  propertyId: idField,
  roomId: idField,
  bedCodes: z.array(codeField).min(1, "Enter at least one bed code.").max(20),
  confirmOverCapacity: z.boolean().default(false),
});

export const archiveBedSchema = z.strictObject({ bedId: idField, reason: reasonField });

/** No two codes alike in one request (any case): a duplicate inside the list is a field error. */
function assertDistinct(codes: readonly string[]): void {
  const seen = new Set<string>();
  for (const code of codes) {
    const key = code.toLowerCase();
    if (seen.has(key))
      throw fieldError("VALIDATION_FAILED", "bedCodes", `"${code}" appears twice.`);
    seen.add(key);
  }
}

function assertCapacity(
  total: number,
  capacity: number,
  confirmed: boolean,
  deps: InventoryDeps,
): void {
  if (total > maxBedsPerRoom(deps)) {
    throw fieldError(
      "VALIDATION_FAILED",
      "bedCodes",
      `A room can have at most ${maxBedsPerRoom(deps)} beds.`,
    );
  }
  if (total > capacity && !confirmed) {
    throw fieldError(
      "VALIDATION_FAILED",
      "confirmOverCapacity",
      `That makes ${total} beds, ${total - capacity} over this room type's capacity of ${capacity}. Confirm to add them anyway.`,
    );
  }
}

export function mapRoomErrors(error: unknown): never {
  const constraint = uniqueViolation(error);
  if (constraint === "rooms_property_number_key") {
    throw new AppError("ROOM_NUMBER_TAKEN", ROOM_NUMBER_TAKEN, { number: [ROOM_NUMBER_TAKEN] });
  }
  if (constraint === "beds_property_code_key") {
    throw new AppError("BED_CODE_TAKEN", BED_CODE_TAKEN, { bedCodes: [BED_CODE_TAKEN] });
  }
  throw error;
}

/**
 * `createRoom` (`inventory.manage`, AC6): the room and its beds in **one transaction**. Bed
 * codes default to `<number>-A`, `<number>-B`, … up to the room type's capacity and can be
 * given instead. A duplicate room number → `ROOM_NUMBER_TAKEN`, a code already used in the
 * property → `BED_CODE_TAKEN` (both from the unique constraints, so concurrent creates have
 * one winner) and nothing is created. Beds beyond the plan's quota → `PLAN_LIMIT_BEDS`
 * (`assertQuota`, atomic with the insert). More beds than the type's capacity need
 * `confirmOverCapacity`. Audited as one `room.created` row listing the bed codes.
 */
export async function createRoom(
  ctx: AuthzCtx,
  rawInput: z.input<typeof createRoomSchema>,
  deps: InventoryDeps = {},
): Promise<{ roomId: string; bedIds: string[] }> {
  const input = createRoomSchema.parse(rawInput);
  authorizeProperty(ctx, "inventory.manage", input.propertyId);
  for (const id of [input.roomTypeId, input.blockId, input.floorId]) {
    if (id && !UUID.test(id)) throw notFound();
  }
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertPropertyWritable(tx, ctx, "inventory.manage", input.propertyId);
        return createRoomIn(tx, actorOf(ctx), input, deps);
      },
      deps.database ?? db(),
    );
  } catch (error) {
    return mapRoomErrors(error);
  }
}

/** Who a write is made for: the organisation and the acting member (the import job's creator). */
export interface InventoryActor {
  orgId: string;
  userId: string;
  role: string;
}

function actorOf(ctx: AuthzCtx): InventoryActor {
  return { orgId: ctx.orgId, userId: ctx.userId, role: ctx.role };
}

/**
 * The write of `createRoom` on a transaction the caller owns (the bulk import's commit job calls
 * it with its own): the type, block and floor checks, the beds' capacity and plan quota, the room
 * and its beds and one `room.created` audit row. The caller has authorised `inventory.manage` and
 * locked the property writable. `extra` is merged into the audit row's `after` (an import batch id).
 */
export async function createRoomIn(
  tx: Transaction,
  actor: InventoryActor,
  input: z.output<typeof createRoomSchema>,
  deps: InventoryDeps,
  extra: Record<string, unknown> = {},
): Promise<{ roomId: string; bedIds: string[] }> {
  const [type] = await tx
    .select({ id: roomTypes.id, capacity: roomTypes.capacity })
    .from(roomTypes)
    .where(and(eq(roomTypes.id, input.roomTypeId), eq(roomTypes.propertyId, input.propertyId)));
  if (!type) throw notFound();
  if (input.blockId) {
    const [block] = await tx
      .select({ id: blocks.id })
      .from(blocks)
      .where(and(eq(blocks.id, input.blockId), eq(blocks.propertyId, input.propertyId)));
    if (!block) throw notFound();
  }
  if (input.floorId) {
    const [floor] = await tx
      .select({ id: floors.id })
      .from(floors)
      .where(and(eq(floors.id, input.floorId), eq(floors.propertyId, input.propertyId)));
    if (!floor) throw notFound();
  }
  const codes = input.bedCodes ?? defaultBedCodes(input.number, type.capacity);
  assertDistinct(codes);
  assertCapacity(codes.length, type.capacity, input.confirmOverCapacity, deps);
  await assertQuota(tx, actor.orgId, { beds: codes.length });

  const [room] = await tx
    .insert(rooms)
    .values({
      orgId: actor.orgId,
      propertyId: input.propertyId,
      roomTypeId: type.id,
      blockId: input.blockId ?? null,
      floorId: input.floorId ?? null,
      number: input.number,
      accessible: input.accessible,
    })
    .returning({ id: rooms.id });
  const created =
    codes.length === 0
      ? []
      : await tx
          .insert(beds)
          .values(
            codes.map((code) => ({
              orgId: actor.orgId,
              propertyId: input.propertyId,
              roomId: room!.id,
              code,
            })),
          )
          .returning({ id: beds.id });
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: "room.created",
    entity: { type: "room", id: room!.id },
    propertyId: input.propertyId,
    after: {
      number: input.number,
      roomTypeId: type.id,
      blockId: input.blockId ?? null,
      floorId: input.floorId ?? null,
      accessible: input.accessible,
      bedCodes: codes,
      ...extra,
    },
  });
  return { roomId: room!.id, bedIds: created.map((bed) => bed.id) };
}

/**
 * `addBeds` (`inventory.manage`, AC7): beds for an existing room. The room row is locked, so
 * two adds at once count each other's beds. Beyond the room type's capacity the call needs
 * `confirmOverCapacity` (the error says by how many). `BED_CODE_TAKEN` as for `createRoom`.
 * Audited as one `bed.added` row.
 */
export async function addBeds(
  ctx: AuthzCtx,
  rawInput: z.input<typeof addBedsSchema>,
  deps: InventoryDeps = {},
): Promise<{ bedIds: string[] }> {
  const input = addBedsSchema.parse(rawInput);
  authorizeProperty(ctx, "inventory.manage", input.propertyId);
  if (!UUID.test(input.roomId)) throw notFound();
  assertDistinct(input.bedCodes);
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        await assertPropertyWritable(tx, ctx, "inventory.manage", input.propertyId);
        return addBedsIn(tx, actorOf(ctx), input, deps);
      },
      deps.database ?? db(),
    );
  } catch (error) {
    return mapRoomErrors(error);
  }
}

/**
 * The write of `addBeds` on a transaction the caller owns: the room locked, the capacity and the
 * plan quota checked, the beds inserted and one `bed.added` audit row. The caller has authorised
 * `inventory.manage` and locked the property writable. `extra` is merged into the audit `after`.
 */
export async function addBedsIn(
  tx: Transaction,
  actor: InventoryActor,
  input: z.output<typeof addBedsSchema>,
  deps: InventoryDeps,
  extra: Record<string, unknown> = {},
): Promise<{ bedIds: string[] }> {
  const [room] = await tx
    .select({ id: rooms.id, number: rooms.number, capacity: roomTypes.capacity })
    .from(rooms)
    .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
    .where(and(eq(rooms.id, input.roomId), eq(rooms.propertyId, input.propertyId)))
    .for("update", { of: rooms });
  if (!room) throw notFound();
  const existing = await tx
    .select({ id: beds.id })
    .from(beds)
    .where(and(eq(beds.roomId, room.id), isNull(beds.archivedAt)));
  assertCapacity(
    existing.length + input.bedCodes.length,
    room.capacity,
    input.confirmOverCapacity,
    deps,
  );
  await assertQuota(tx, actor.orgId, { beds: input.bedCodes.length });
  const created = await tx
    .insert(beds)
    .values(
      input.bedCodes.map((code) => ({
        orgId: actor.orgId,
        propertyId: input.propertyId,
        roomId: room.id,
        code,
      })),
    )
    .returning({ id: beds.id });
  await recordAudit(tx, {
    orgId: actor.orgId,
    actor: { userId: actor.userId, role: actor.role },
    action: "bed.added",
    entity: { type: "room", id: room.id },
    propertyId: input.propertyId,
    after: { room: room.number, bedCodes: input.bedCodes, ...extra },
  });
  return { bedIds: created.map((bed) => bed.id) };
}

/**
 * `archiveBed` (`inventory.manage`, AC7): with a reason. A bed with a stay → `BED_OCCUPIED`
 * (read through `staysByBed`). The row stays; the bed leaves every count and the board.
 * Audited `bed.archived` with the reason.
 */
export async function archiveBed(
  ctx: AuthzCtx,
  rawInput: z.input<typeof archiveBedSchema>,
  deps: InventoryDeps = {},
): Promise<{ bedId: string }> {
  const input = archiveBedSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const bed = await loadBed(tx, ctx, "inventory.manage", input.bedId, "update");
      await assertPropertyWritable(tx, ctx, "inventory.manage", bed.propertyId);
      if (bed.archivedAt) throw new AppError("INVALID_TRANSITION", "This bed is already archived.");
      if ((await staysByBed(tx, [bed.id], (deps.clock ?? systemClock).now())).has(bed.id)) {
        throw new AppError("BED_OCCUPIED", "This bed has a resident or a hold. End that first.");
      }
      await tx.update(beds).set({ archivedAt: new Date() }).where(eq(beds.id, bed.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "bed.archived",
        entity: { type: "bed", id: bed.id },
        propertyId: bed.propertyId,
        reason: input.reason,
        before: { code: bed.code, archived: false },
        after: { archived: true },
      });
      return { bedId: bed.id };
    },
    deps.database ?? db(),
  );
}

export interface RoomView {
  id: string;
  number: string;
  accessible: boolean;
  roomTypeId: string;
  roomTypeName: string;
  capacity: number;
  blockName: string | null;
  floorLabel: string | null;
  /** Non-archived beds only. */
  beds: {
    id: string;
    code: string;
    condition: (typeof beds.$inferSelect)["condition"];
    state: BedState;
  }[];
}

/** The rooms of a property with their non-archived beds (`property.view`). */
export async function listRooms(
  ctx: AuthzCtx,
  rawInput: { propertyId: string },
  deps: InventoryDeps = {},
): Promise<RoomView[]> {
  const { propertyId } = z.strictObject({ propertyId: idField }).parse(rawInput);
  authorizeProperty(ctx, "property.view", propertyId);
  return withTenant(
    ctx,
    async (tx) => {
      await loadProperty(tx, ctx, "property.view", propertyId);
      const roomRows = await tx
        .select({
          id: rooms.id,
          number: rooms.number,
          accessible: rooms.accessible,
          roomTypeId: rooms.roomTypeId,
          roomTypeName: roomTypes.name,
          capacity: roomTypes.capacity,
          blockName: blocks.name,
          floorLabel: floors.label,
        })
        .from(rooms)
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .leftJoin(blocks, eq(blocks.id, rooms.blockId))
        .leftJoin(floors, eq(floors.id, rooms.floorId))
        .where(eq(rooms.propertyId, propertyId))
        .orderBy(asc(rooms.number));
      const bedRows = await tx
        .select({ id: beds.id, roomId: beds.roomId, code: beds.code, condition: beds.condition })
        .from(beds)
        .where(and(eq(beds.propertyId, propertyId), isNull(beds.archivedAt)))
        .orderBy(asc(beds.code));
      const stays = await staysByBed(
        tx,
        bedRows.map((bed) => bed.id),
        (deps.clock ?? systemClock).now(),
      );
      return roomRows.map((room) => ({
        ...room,
        beds: bedRows
          .filter((bed) => bed.roomId === room.id)
          .map(({ id, code, condition }) => ({
            id,
            code,
            condition,
            state: bedState(condition, stays.get(id)?.kind),
          })),
      }));
    },
    deps.database ?? db(),
  );
}
