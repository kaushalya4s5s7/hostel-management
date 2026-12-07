import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BED_STATES, bedState, type BedCondition, type BedState } from "@/lib/bed-state";
import { beds, rooms } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { boardFor, type Board } from "@/server/inventory/board";
import { setBedCondition } from "@/server/inventory/conditions";
import { createProperty, listProperties } from "@/server/inventory/properties";
import { archiveBed, createRoom, upsertRoomType } from "@/server/inventory/rooms";
import { upsertBlock, upsertFloor } from "@/server/inventory/structure";
import {
  codeOf,
  database,
  deps,
  fieldErrorsOf,
  newOrg,
  newStaff,
  pool,
  roomDeps,
  setPlan,
  type Org,
} from "../support/inventory";

/**
 * The occupancy board and its summary against the real database as app_rw
 * (properties-and-inventory-05): AC9 (the summary equals the beds listed, under every filter
 * combination; archived beds are absent; invalid filters are VALIDATION_FAILED; scope), and the
 * 1,000-bed read budget (spec Non-functional: 300 ms).
 */
afterAll(() => pool.end());

const base = { name: "Board House", address: "1 Test Road", mode: "pg" as const };

type Raw = {
  bed_id: string;
  condition: BedCondition;
  block_id: string | null;
  floor_id: string | null;
};

/** The beds of a property straight from the tables, as the board is meant to see them. */
async function rawBeds(org: Org, propertyId: string): Promise<Raw[]> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (
        await tx.execute<Raw>(
          sql`select b.id as bed_id, b.condition, r.block_id, r.floor_id
                from beds b join rooms r on r.id = b.room_id
               where b.property_id = ${propertyId} and b.archived_at is null`,
        )
      ).rows,
    database,
  );
}

function flatten(board: Board) {
  return board.blocks.flatMap((b) => b.floors.flatMap((f) => f.rooms.flatMap((r) => r.beds)));
}

describe("the board and its summary (AC9)", () => {
  let org: Org;
  let property: string;
  let blockA: string;
  let blockB: string;
  let floor0: string;
  let floor1: string;
  let allBeds: string[] = [];

  beforeAll(async () => {
    org = await newOrg("board");
    property = (await createProperty(org.ownerCtx, { ...base, code: "BO-1" }, deps)).propertyId;
    blockA = (await upsertBlock(org.ownerCtx, { propertyId: property, name: "A" }, deps)).blockId;
    blockB = (await upsertBlock(org.ownerCtx, { propertyId: property, name: "B" }, deps)).blockId;
    floor0 = (
      await upsertFloor(org.ownerCtx, { propertyId: property, label: "Ground", level: 0 }, deps)
    ).floorId;
    floor1 = (
      await upsertFloor(org.ownerCtx, { propertyId: property, label: "First", level: 1 }, deps)
    ).floorId;
    const { roomTypeId } = await upsertRoomType(
      org.ownerCtx,
      { propertyId: property, name: "Triple", capacity: 3 },
      roomDeps,
    );
    const placements: [string, string | null, string | null][] = [
      ["101", blockA, floor0],
      ["102", blockA, floor0],
      ["201", blockA, floor1],
      ["301", blockB, floor0],
      ["302", blockB, floor1],
      ["900", null, null],
      ["10", blockA, floor0],
    ];
    for (const [number, blockId, floorId] of placements) {
      const room = await createRoom(
        org.ownerCtx,
        { propertyId: property, number, roomTypeId, blockId, floorId },
        roomDeps,
      );
      allBeds.push(...room.bedIds);
    }
    // a mix of conditions, and two archived beds
    const conditions: BedCondition[] = ["cleaning", "maintenance", "blocked"];
    for (const [i, bedId] of allBeds.slice(0, 9).entries()) {
      await setBedCondition(
        org.ownerCtx,
        { bedId, condition: conditions[i % 3]!, reason: "Board test" },
        deps,
      );
    }
    for (const bedId of allBeds.slice(-2)) {
      await archiveBed(org.ownerCtx, { bedId, reason: "Board test" }, roomDeps);
    }
    allBeds = allBeds.slice(0, -2);
  });

  it("lists every non-archived bed, grouped block → floor → room, and omits archived ones", async () => {
    const board = await boardFor(org.ownerCtx, { propertyId: property }, deps);
    const listed = flatten(board).map((b) => b.id);
    expect(listed.sort()).toEqual([...allBeds].sort());
    expect(board.blocks.map((b) => b.name)).toEqual(["A", "B", null]);
    const blockAGroups = board.blocks[0]!.floors;
    expect(blockAGroups.map((f) => f.label)).toEqual(["Ground", "First"]);
    // natural room order: 10 before 101
    expect(blockAGroups[0]!.rooms.map((r) => r.number)).toEqual(["10", "101", "102"]);
    expect(board.property).toMatchObject({ code: "BO-1", status: "active" });
  });

  it("the summary equals the beds listed and an independent count, under every filter combination", async () => {
    const raw = await rawBeds(org, property);
    const states: (BedState | undefined)[] = [undefined, ...BED_STATES];
    const blocks = [undefined, blockA, blockB, "none"];
    const floors = [undefined, floor0, floor1, "none"];
    let checked = 0;
    for (const state of states) {
      for (const blockId of blocks) {
        for (const floorId of floors) {
          const board = await boardFor(
            org.ownerCtx,
            { propertyId: property, state, blockId, floorId },
            deps,
          );
          const listed = flatten(board);
          const expected = raw.filter(
            (r) =>
              (state === undefined || bedState(r.condition, undefined) === state) &&
              (blockId === undefined ||
                (blockId === "none" ? r.block_id === null : r.block_id === blockId)) &&
              (floorId === undefined ||
                (floorId === "none" ? r.floor_id === null : r.floor_id === floorId)),
          );
          // from the listed beds
          expect(board.summary.physical).toBe(listed.length);
          expect(board.summary.sellable).toBe(listed.filter((b) => b.condition === "ready").length);
          for (const s of BED_STATES) {
            expect(board.summary.byState[s]).toBe(listed.filter((b) => b.state === s).length);
          }
          // and from the tables
          expect(listed.map((b) => b.id).sort()).toEqual(expected.map((r) => r.bed_id).sort());
          expect(board.summary.sellable).toBe(
            expected.filter((r) => r.condition === "ready").length,
          );
          checked += 1;
        }
      }
    }
    expect(checked).toBe(7 * 4 * 4);
  });

  it("the unfiltered summary equals the property's row on the Properties list", async () => {
    const board = await boardFor(org.ownerCtx, { propertyId: property }, deps);
    const row = (await listProperties(org.ownerCtx, {}, deps)).properties.find(
      (p) => p.id === property,
    )!;
    expect({ physical: board.summary.physical, sellable: board.summary.sellable }).toEqual({
      physical: row.physicalBeds,
      sellable: row.sellableBeds,
    });
    expect(Object.values(board.summary.byState).reduce((a, b) => a + b, 0)).toBe(
      board.summary.physical,
    );
  });

  it("refuses filters outside the allow-list with VALIDATION_FAILED", async () => {
    expect(
      await fieldErrorsOf(
        boardFor(org.ownerCtx, { propertyId: property, state: "haunted" as "vacant" }, deps),
      ),
    ).toEqual(["state"]);
    expect(
      await fieldErrorsOf(
        boardFor(org.ownerCtx, { propertyId: property, blockId: "x; drop" }, deps),
      ),
    ).toEqual(["blockId"]);
    expect(
      await fieldErrorsOf(boardFor(org.ownerCtx, { propertyId: property, floorId: "7" }, deps)),
    ).toEqual(["floorId"]);
  });

  it("every staff role in scope can read; out of scope and foreign properties are NOT_FOUND", async () => {
    for (const role of ["warden", "accountant", "maintenance"] as const) {
      const staff = await newStaff(org, role, [property]);
      expect(await codeOf(boardFor(staff.ctx, { propertyId: property }, deps))).toBe("ok");
    }
    const other = (await createProperty(org.ownerCtx, { ...base, code: "BO-2" }, deps)).propertyId;
    const scoped = await newStaff(org, "warden", [property]);
    expect(await codeOf(boardFor(scoped.ctx, { propertyId: other }, deps))).toBe("NOT_FOUND");
    const foreign = await newOrg("board-foreign");
    expect(await codeOf(boardFor(foreign.ownerCtx, { propertyId: property }, deps))).toBe(
      "NOT_FOUND",
    );
  });

  it("an archived property's board still reads, with nothing sellable", async () => {
    const { archiveProperty } = await import("@/server/inventory/properties");
    const closing = (await createProperty(org.ownerCtx, { ...base, code: "BO-3" }, deps))
      .propertyId;
    const { roomTypeId } = await upsertRoomType(
      org.ownerCtx,
      { propertyId: closing, name: "Single", capacity: 1 },
      roomDeps,
    );
    await createRoom(org.ownerCtx, { propertyId: closing, number: "1", roomTypeId }, roomDeps);
    await archiveProperty(org.ownerCtx, { propertyId: closing, reason: "Closed" }, deps);
    const board = await boardFor(org.ownerCtx, { propertyId: closing }, deps);
    expect(board.summary).toMatchObject({ physical: 1, sellable: 0 });
    expect(board.property.status).toBe("archived");
  });
});

describe("a property with 1,000 beds (spec Non-functional)", () => {
  it("reads the board and the property list within the 300 ms budget", async () => {
    const org = await newOrg("big");
    // Business allows 750 beds: the services create the first 740, the last 260 are inserted
    // directly (the budget is about reads, not about the plan).
    await setPlan(org, "business");
    const { propertyId } = await createProperty(org.ownerCtx, { ...base, code: "BIG" }, deps);
    const { roomTypeId } = await upsertRoomType(
      org.ownerCtx,
      { propertyId, name: "Dorm", capacity: 20 },
      roomDeps,
    );
    for (let n = 1; n <= 37; n += 1) {
      await createRoom(org.ownerCtx, { propertyId, number: String(n), roomTypeId }, roomDeps);
    }
    await withTenant(
      { orgId: org.orgId },
      async (tx) => {
        for (let n = 38; n <= 50; n += 1) {
          const [room] = await tx
            .insert(rooms)
            .values({ orgId: org.orgId, propertyId, roomTypeId, number: String(n) })
            .returning({ id: rooms.id });
          await tx.insert(beds).values(
            Array.from({ length: 20 }, (_, i) => ({
              orgId: org.orgId,
              propertyId,
              roomId: room!.id,
              code: `${n}-${i + 1}`,
            })),
          );
        }
      },
      database,
    );

    const median = async (run: () => Promise<unknown>) => {
      const times: number[] = [];
      for (let i = 0; i < 7; i += 1) {
        const start = performance.now();
        await run();
        times.push(performance.now() - start);
      }
      return times.sort((a, b) => a - b)[3]!;
    };
    const board = await boardFor(org.ownerCtx, { propertyId }, deps);
    expect(board.summary).toMatchObject({ physical: 1000, sellable: 1000 });
    expect(await median(() => boardFor(org.ownerCtx, { propertyId }, deps))).toBeLessThan(300);
    expect(await median(() => listProperties(org.ownerCtx, {}, deps))).toBeLessThan(300);
  }, 60_000);
});
