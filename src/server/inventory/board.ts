import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { BED_STATES, bedState, type BedCondition, type BedState } from "@/lib/bed-state";
import { systemClock } from "../adapters/clock";
import { db } from "../db/client";
import { beds, blocks, floors, roomTypes, rooms } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { authorizeProperty, idField, loadProperty, UUID, type InventoryDeps } from "./common";
import { staysByBed } from "./stays";

/*
 * The occupancy board (F2.4): one property's beds grouped block → floor → room, each with its
 * shown state, and a summary computed from the very beds it returns, so the two can't disagree.
 */

/** A block or floor filter: an id of this property, or `none` for rooms without one. */
const scopeFilter = z
  .string()
  .max(64)
  .refine(
    (value) => value === "none" || UUID.test(value),
    "Choose a block or floor from the list.",
  );

export const boardQuerySchema = z.strictObject({
  propertyId: idField,
  state: z.enum(BED_STATES, { error: "Choose a state from the list." }).optional(),
  blockId: scopeFilter.optional(),
  floorId: scopeFilter.optional(),
});

export interface BoardBed {
  id: string;
  code: string;
  condition: BedCondition;
  state: BedState;
}

export interface BoardRoom {
  id: string;
  number: string;
  roomTypeName: string;
  accessible: boolean;
  beds: BoardBed[];
}

export interface BoardFloor {
  floorId: string | null;
  label: string | null;
  rooms: BoardRoom[];
}

export interface BoardBlock {
  blockId: string | null;
  name: string | null;
  floors: BoardFloor[];
}

export interface BoardSummary {
  /** Non-archived beds listed. */
  physical: number;
  /** Listed beds that are `ready`, in an active property. */
  sellable: number;
  byState: Record<BedState, number>;
}

export interface Board {
  property: { id: string; name: string; code: string; status: "active" | "archived" };
  blocks: BoardBlock[];
  summary: BoardSummary;
  /** For the filter controls. */
  options: { blocks: { id: string; name: string }[]; floors: { id: string; label: string }[] };
}

const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/**
 * `boardFor` (`property.view`, AC9): every non-archived bed of a property in the caller's scope
 * with its state, grouped block → floor → room (rooms without a block or floor last), after the
 * filters (state, block, floor: allow-listed; anything else → `VALIDATION_FAILED`). The summary
 * (physical, sellable, per state) is computed from the beds in the result, under every filter.
 * Two reads of the structure plus one of the beds, however many beds there are.
 */
export async function boardFor(
  ctx: AuthzCtx,
  rawInput: z.input<typeof boardQuerySchema>,
  deps: InventoryDeps = {},
): Promise<Board> {
  const query = boardQuerySchema.parse(rawInput);
  authorizeProperty(ctx, "property.view", query.propertyId);
  return withTenant(
    ctx,
    async (tx) => {
      const property = await loadProperty(tx, ctx, "property.view", query.propertyId);
      const structure = {
        blocks: await tx
          .select({ id: blocks.id, name: blocks.name })
          .from(blocks)
          .where(eq(blocks.propertyId, property.id))
          .orderBy(asc(blocks.name)),
        floors: await tx
          .select({ id: floors.id, label: floors.label, level: floors.level })
          .from(floors)
          .where(eq(floors.propertyId, property.id))
          .orderBy(asc(floors.level), asc(floors.label)),
      };
      const rows = await tx
        .select({
          bedId: beds.id,
          code: beds.code,
          condition: beds.condition,
          roomId: rooms.id,
          number: rooms.number,
          accessible: rooms.accessible,
          roomTypeName: roomTypes.name,
          blockId: rooms.blockId,
          floorId: rooms.floorId,
        })
        .from(beds)
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .where(
          and(
            eq(beds.propertyId, property.id),
            isNull(beds.archivedAt),
            query.blockId === undefined
              ? undefined
              : query.blockId === "none"
                ? isNull(rooms.blockId)
                : eq(rooms.blockId, query.blockId),
            query.floorId === undefined
              ? undefined
              : query.floorId === "none"
                ? isNull(rooms.floorId)
                : eq(rooms.floorId, query.floorId),
          ),
        )
        .orderBy(asc(beds.code));
      const stays = await staysByBed(
        tx,
        rows.map((row) => row.bedId),
        (deps.clock ?? systemClock).now(),
      );

      const listed = rows
        .map((row) => ({ ...row, state: bedState(row.condition, stays.get(row.bedId)?.kind) }))
        .filter((row) => query.state === undefined || row.state === query.state);

      const summary: BoardSummary = {
        physical: listed.length,
        sellable: listed.filter((row) => row.condition === "ready" && property.status === "active")
          .length,
        byState: Object.fromEntries(
          BED_STATES.map((state) => [state, listed.filter((row) => row.state === state).length]),
        ) as Record<BedState, number>,
      };

      const blockName = new Map(structure.blocks.map((b) => [b.id, b.name]));
      const floorOf = new Map(structure.floors.map((f) => [f.id, f]));
      const roomsById = new Map<
        string,
        BoardRoom & { blockId: string | null; floorId: string | null }
      >();
      for (const row of listed) {
        let room = roomsById.get(row.roomId);
        if (!room) {
          room = {
            id: row.roomId,
            number: row.number,
            roomTypeName: row.roomTypeName,
            accessible: row.accessible,
            blockId: row.blockId,
            floorId: row.floorId,
            beds: [],
          };
          roomsById.set(row.roomId, room);
        }
        room.beds.push({
          id: row.bedId,
          code: row.code,
          condition: row.condition,
          state: row.state,
        });
      }

      // Group: block (by name, none last) → floor (by level, none last) → room (natural order).
      const grouped = new Map<string | null, Map<string | null, BoardRoom[]>>();
      for (const room of [...roomsById.values()].sort((a, b) => byNumber(a.number, b.number))) {
        const floorsOfBlock = grouped.get(room.blockId) ?? new Map<string | null, BoardRoom[]>();
        const inFloor = floorsOfBlock.get(room.floorId) ?? [];
        inFloor.push(room);
        floorsOfBlock.set(room.floorId, inFloor);
        grouped.set(room.blockId, floorsOfBlock);
      }
      const blockIds = [...grouped.keys()].sort((a, b) =>
        a === b
          ? 0
          : a === null
            ? 1
            : b === null
              ? -1
              : byNumber(blockName.get(a) ?? "", blockName.get(b) ?? ""),
      );
      const result: BoardBlock[] = blockIds.map((blockId) => {
        const floorsOfBlock = grouped.get(blockId)!;
        const floorIds = [...floorsOfBlock.keys()].sort((a, b) => {
          if (a === b) return 0;
          if (a === null) return 1;
          if (b === null) return -1;
          return (floorOf.get(a)?.level ?? 0) - (floorOf.get(b)?.level ?? 0);
        });
        return {
          blockId,
          name: blockId === null ? null : (blockName.get(blockId) ?? null),
          floors: floorIds.map((floorId) => ({
            floorId,
            label: floorId === null ? null : (floorOf.get(floorId)?.label ?? null),
            rooms: floorsOfBlock.get(floorId)!,
          })),
        };
      });

      return {
        property: {
          id: property.id,
          name: property.name,
          code: property.code,
          status: property.status,
        },
        blocks: result,
        summary,
        options: {
          blocks: structure.blocks,
          floors: structure.floors.map(({ id, label }) => ({ id, label })),
        },
      };
    },
    deps.database ?? db(),
  );
}
