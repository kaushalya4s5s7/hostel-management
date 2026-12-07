import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { parseRupees, parseYesNo } from "@/lib/imports/values";
import { propertyDate } from "@/lib/dates";
import { blocks, beds, floors, properties, roomTypes, rooms } from "../db/schema";
import { inList } from "../db/in-list";
import { env } from "../env";
import { AppError } from "../errors";
import {
  addBedsIn,
  createRateCardIn,
  createRoomIn,
  createRoomTypeIn,
  mapRoomErrors,
} from "../inventory/rooms";
import { createBlockIn, createFloorIn } from "../inventory/structure";
import { uniqueViolation } from "../inventory/common";
import { subscriptionFor, usage } from "../subscriptions/service";
import type { RowError } from "./common";
import {
  cellOf,
  type CommitContext,
  type KindHandler,
  type StagedRow,
  type ValidateContext,
  type Verdict,
} from "./kinds";

/*
 * Kind `inventory` (F5.1): one row per bed. Rows of one room number make one room; a room type,
 * block or floor that doesn't exist is created from its name (like the structure form); a bed code
 * already in the property is `exists`. The plan's bed quota is checked for the whole file at the
 * dry run (every new bed row is refused together) and again per bed at the commit.
 */

export interface InventoryNorm extends Record<string, unknown> {
  roomType: string;
  capacity: number;
  monthlyPaise: number;
  roomNumber: string;
  bedCode: string;
  block: string | null;
  floor: string | null;
  accessible: boolean;
}

const RATE_MAX_PAISE = 10_000_000 * 100;
const err = (field: string, code: string, message: string): RowError => ({ field, code, message });

function maxBeds(limits: ValidateContext["limits"]): number {
  return Math.min(limits?.MAX_BEDS_PER_ROOM ?? env().MAX_BEDS_PER_ROOM, 20);
}

function textField(
  errors: RowError[],
  value: string,
  field: string,
  label: string,
  max: number,
  required: boolean,
): string {
  if (value === "") {
    if (required) errors.push(err(field, "REQUIRED", `Enter the ${label}.`));
  } else if (value.length > max) {
    errors.push(err(field, "TOO_LONG", `Use at most ${max} characters.`));
  }
  return value;
}

/** A row's values through the inventory rules, or its errors. */
export function judgeInventory(
  vc: Pick<ValidateContext, "headerOf" | "limits">,
  row: StagedRow,
): { norm: InventoryNorm } | { errors: RowError[] } {
  const errors: RowError[] = [];
  const cell = (field: string) => cellOf(vc, row, field);
  const roomType = textField(errors, cell("roomType"), "roomType", "room type", 60, true);
  const roomNumber = textField(errors, cell("roomNumber"), "roomNumber", "room number", 20, true);
  const bedCode = textField(errors, cell("bedCode"), "bedCode", "bed code", 30, true);
  const block = textField(errors, cell("block"), "block", "block", 60, false);
  const floor = textField(errors, cell("floor"), "floor", "floor", 60, false);

  let capacity = 0;
  const capacityText = cell("capacity");
  if (capacityText === "") errors.push(err("capacity", "REQUIRED", "Enter the capacity."));
  else if (!/^\d+$/.test(capacityText)) {
    errors.push(err("capacity", "INVALID_FORMAT", "Use a whole number."));
  } else {
    capacity = Number(capacityText);
    if (capacity < 1 || capacity > maxBeds(vc.limits)) {
      errors.push(err("capacity", "OUT_OF_RANGE", `Use a number from 1 to ${maxBeds(vc.limits)}.`));
    }
  }
  let monthlyPaise = 0;
  const rateText = cell("monthlyRate");
  if (rateText === "") errors.push(err("monthlyRate", "REQUIRED", "Enter the monthly rate."));
  else {
    const paise = parseRupees(rateText);
    if (paise === null) {
      errors.push(err("monthlyRate", "INVALID_FORMAT", "Enter rupees with at most 2 decimals."));
    } else if (paise < 0 || paise > RATE_MAX_PAISE) {
      errors.push(err("monthlyRate", "OUT_OF_RANGE", "Use an amount from ₹0 to ₹1,00,00,000."));
    } else monthlyPaise = paise;
  }
  const accessible = parseYesNo(cell("accessible"));
  if (accessible === null) errors.push(err("accessible", "INVALID_FORMAT", "Use yes or no."));

  if (errors.length > 0) return { errors };
  return {
    norm: {
      roomType,
      capacity,
      monthlyPaise,
      roomNumber,
      bedCode,
      block: block || null,
      floor: floor || null,
      accessible: accessible === true,
    },
  };
}

interface Seen {
  rowNumber: number;
  norm: InventoryNorm;
  outcome: "valid" | "exists";
}

export const inventoryKind: KindHandler = {
  async validateChunk(vc, rows): Promise<Verdict[]> {
    const judged = rows.map((row) => ({ row, result: judgeInventory(vc, row) }));
    const ok = judged.flatMap((j) =>
      "norm" in j.result ? [{ row: j.row, norm: j.result.norm }] : [],
    );
    const propertyId = vc.batch.propertyId;
    const codes = [...new Set(ok.map((r) => r.norm.bedCode))];
    const numbers = [...new Set(ok.map((r) => r.norm.roomNumber))];
    const typeNames = [...new Set(ok.map((r) => r.norm.roomType))];

    // One lookup per rule for the whole chunk.
    const takenCodes = new Set(
      codes.length === 0
        ? []
        : (
            await vc.tx
              .select({ code: beds.code })
              .from(beds)
              .where(and(eq(beds.propertyId, propertyId), inArray(beds.code, codes)))
          ).map((r) => r.code),
    );
    const existingRooms = new Map<string, { id: string; capacity: number }>();
    const bedsInRoom = new Map<string, number>();
    if (numbers.length > 0) {
      const found = await vc.tx
        .select({ id: rooms.id, number: rooms.number, capacity: roomTypes.capacity })
        .from(rooms)
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .where(and(eq(rooms.propertyId, propertyId), inArray(rooms.number, numbers)));
      for (const room of found) existingRooms.set(room.number, room);
      if (found.length > 0) {
        const counts = await vc.tx.execute<{ room_id: string; n: number }>(sql`
          select room_id, count(*)::int as n from beds
           where property_id = ${propertyId}::uuid and archived_at is null
             and ${inList(
               sql`room_id::text`,
               found.map((r) => r.id),
             )}
           group by room_id`);
        for (const c of counts.rows) bedsInRoom.set(c.room_id, c.n);
      }
    }
    const existingTypes = new Set(
      typeNames.length === 0
        ? []
        : (
            await vc.tx
              .select({ name: roomTypes.name })
              .from(roomTypes)
              .where(and(eq(roomTypes.propertyId, propertyId), inArray(roomTypes.name, typeNames)))
          ).map((r) => r.name),
    );
    const lowest = ok.length > 0 ? Math.min(...ok.map((r) => r.row.rowNumber)) : 0;
    const earlier: Seen[] =
      ok.length === 0
        ? []
        : (
            await vc.tx.execute<{
              row_number: number;
              norm: InventoryNorm;
              outcome: "valid" | "exists";
            }>(sql`
              select row_number, norm, outcome from import_rows
               where batch_id = ${vc.batch.id}::uuid and row_number < ${lowest}
                 and outcome in ('valid', 'exists')
                 and (${inList(sql`norm->>'roomNumber'`, numbers)}
                      or ${inList(
                        sql`lower(norm->>'bedCode')`,
                        codes.map((c) => c.toLowerCase()),
                      )}
                      or ${inList(sql`norm->>'roomType'`, typeNames)})
               order by row_number`)
          ).rows.map((r) => ({ rowNumber: r.row_number, norm: r.norm, outcome: r.outcome }));

    const seen: Seen[] = [...earlier];
    const verdicts = new Map<string, Verdict>();
    for (const { row, norm } of ok) {
      const invalid = (error: RowError): Verdict => ({
        id: row.id,
        outcome: "invalid",
        errors: [error],
        norm: null,
      });
      let verdict: Verdict;
      const sameCode = seen.find(
        (s) => s.norm.bedCode.toLowerCase() === norm.bedCode.toLowerCase(),
      );
      const group = seen.find((s) => s.norm.roomNumber === norm.roomNumber);
      const typeRow = seen.find((s) => s.norm.roomType === norm.roomType);
      const room = existingRooms.get(norm.roomNumber);
      if (sameCode) {
        verdict = invalid(
          err(
            "bedCode",
            "DUPLICATE_IN_FILE",
            `This bed code is also in row ${sameCode.rowNumber}.`,
          ),
        );
      } else if (takenCodes.has(norm.bedCode)) {
        verdict = {
          id: row.id,
          outcome: "exists",
          errors: [err("bedCode", "EXISTS", "This bed is already in the property.")],
          norm,
        };
      } else if (
        group &&
        (group.norm.roomType !== norm.roomType ||
          group.norm.block !== norm.block ||
          group.norm.floor !== norm.floor ||
          group.norm.accessible !== norm.accessible)
      ) {
        verdict = invalid(
          err(
            "roomNumber",
            "CONFLICTING_ROOM",
            `Row ${group.rowNumber} describes room ${norm.roomNumber} with another room type, block, floor or access.`,
          ),
        );
      } else if (
        !existingTypes.has(norm.roomType) &&
        typeRow &&
        (typeRow.norm.capacity !== norm.capacity || typeRow.norm.monthlyPaise !== norm.monthlyPaise)
      ) {
        verdict = invalid(
          err(
            "roomType",
            "CONFLICTING_ROOM",
            `Row ${typeRow.rowNumber} gives this room type another capacity or rate.`,
          ),
        );
      } else {
        const capacity = room?.capacity ?? norm.capacity;
        const already = room ? (bedsInRoom.get(room.id) ?? 0) : 0;
        const inFile = seen.filter(
          (s) => s.outcome === "valid" && s.norm.roomNumber === norm.roomNumber,
        ).length;
        verdict =
          already + inFile + 1 > capacity
            ? invalid(
                err(
                  "bedCode",
                  "OUT_OF_RANGE",
                  `Room ${norm.roomNumber} would have more than its ${capacity} beds.`,
                ),
              )
            : { id: row.id, outcome: "valid", errors: [], norm };
      }
      verdicts.set(row.id, verdict);
      if (verdict.outcome === "valid" || verdict.outcome === "exists") {
        seen.push({ rowNumber: row.rowNumber, norm, outcome: verdict.outcome });
      }
    }
    return judged.map(({ row, result }) =>
      "errors" in result
        ? { id: row.id, outcome: "invalid" as const, errors: result.errors, norm: null }
        : verdicts.get(row.id)!,
    );
  },

  async finishValidation(tx, batch) {
    const { rows } = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from import_rows
           where batch_id = ${batch.id}::uuid and outcome = 'valid'`,
    );
    const adding = rows[0]?.n ?? 0;
    if (adding === 0) return {};
    const subscription = await subscriptionFor(tx, batch.orgId);
    if (!subscription) return {};
    const used = await usage(tx, batch.orgId);
    const left = Math.max(0, subscription.plan.maxBeds - used.beds);
    if (adding <= left) return {};
    const message = `Your ${subscription.plan.name} plan has room for ${left} more beds and this file adds ${adding}.`;
    await tx.execute(sql`
      update import_rows
         set outcome = 'invalid',
             errors = ${JSON.stringify([err("bedCode", "PLAN_LIMIT_BEDS", message)])}::jsonb
       where batch_id = ${batch.id}::uuid and outcome = 'valid'`);
    return { blockingError: "PLAN_LIMIT_BEDS" };
  },

  async commitRow(cc: CommitContext, row: StagedRow): Promise<string> {
    const norm = row.norm as InventoryNorm;
    const { tx, batch } = cc;
    const actor = { orgId: batch.orgId, userId: cc.actor.userId, role: cc.actor.role };
    const extra = { importBatchId: batch.id };
    const propertyId = batch.propertyId;
    const deps = { limits: { MAX_BEDS_PER_ROOM: maxBeds(cc.limits) } };
    try {
      const [property] = await tx
        .select({ timezone: properties.timezone })
        .from(properties)
        .where(and(eq(properties.id, propertyId), eq(properties.orgId, batch.orgId)));

      const [room] = await tx
        .select({ id: rooms.id })
        .from(rooms)
        .where(and(eq(rooms.propertyId, propertyId), eq(rooms.number, norm.roomNumber)));
      if (room) {
        const { bedIds } = await addBedsIn(
          tx,
          actor,
          { propertyId, roomId: room.id, bedCodes: [norm.bedCode], confirmOverCapacity: false },
          deps,
          extra,
        );
        return bedIds[0]!;
      }

      let [type] = await tx
        .select({ id: roomTypes.id })
        .from(roomTypes)
        .where(and(eq(roomTypes.propertyId, propertyId), eq(roomTypes.name, norm.roomType)));
      if (!type) {
        type = await createRoomTypeIn(
          tx,
          actor,
          propertyId,
          { name: norm.roomType, capacity: norm.capacity, amenities: [] },
          extra,
        );
        const from =
          batch.cutoverDate ?? propertyDate(cc.now, property?.timezone ?? "Asia/Kolkata");
        await createRateCardIn(
          tx,
          actor,
          propertyId,
          {
            roomTypeId: type.id,
            monthlyPaise: norm.monthlyPaise,
            depositPaise: 0,
            effectiveFrom: from,
          },
          extra,
        );
      }
      let blockId: string | null = null;
      if (norm.block) {
        const [found] = await tx
          .select({ id: blocks.id })
          .from(blocks)
          .where(and(eq(blocks.propertyId, propertyId), eq(blocks.name, norm.block)));
        blockId = found?.id ?? (await createBlockIn(tx, actor, propertyId, norm.block, extra)).id;
      }
      let floorId: string | null = null;
      if (norm.floor) {
        const [found] = await tx
          .select({ id: floors.id })
          .from(floors)
          .where(and(eq(floors.propertyId, propertyId), eq(floors.label, norm.floor)));
        if (found) floorId = found.id;
        else {
          const level = /^-?\d{1,3}$/.test(norm.floor)
            ? Number(norm.floor)
            : /^ground$/i.test(norm.floor)
              ? 0
              : ((
                  await tx.execute<{ next: number }>(
                    sql`select coalesce(max(level) + 1, 0)::int as next from floors
                         where property_id = ${propertyId}::uuid`,
                  )
                ).rows[0]?.next ?? 0);
          const clamped = Math.min(200, Math.max(-5, level));
          floorId = (
            await createFloorIn(tx, actor, propertyId, { label: norm.floor, level: clamped }, extra)
          ).id;
        }
      }
      const created = await createRoomIn(
        tx,
        actor,
        {
          propertyId,
          number: norm.roomNumber,
          roomTypeId: type.id,
          blockId,
          floorId,
          accessible: norm.accessible,
          bedCodes: [norm.bedCode],
          confirmOverCapacity: false,
        },
        deps,
        extra,
      );
      return created.bedIds[0]!;
    } catch (error) {
      if (error instanceof AppError) throw error;
      const constraint = uniqueViolation(error);
      if (
        constraint === "room_types_property_name_key" ||
        constraint === "blocks_property_name_key" ||
        constraint === "floors_property_label_key"
      ) {
        throw new AppError("NAME_TAKEN", "That name was just taken.");
      }
      return mapRoomErrors(error);
    }
  },
};
