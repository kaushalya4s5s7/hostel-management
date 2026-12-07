import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { commitImport } from "@/server/imports";
import { createProperty } from "@/server/inventory/properties";
import { createRoom, upsertRoomType } from "@/server/inventory/rooms";
import {
  auditRows,
  batchRow,
  committedBatch,
  csv,
  importDeps,
  rowsOf,
  validatedBatch,
  type Deps,
} from "../support/imports";
import {
  codeOf,
  database,
  deps as inventoryDeps,
  newOrg,
  next,
  pool,
  roomDeps,
  setPlan,
  setSubscription,
  type Org,
} from "../support/inventory";

/** Bulk import of rooms and beds (bulk-import-03): AC8 (types, rooms, beds) and AC9 (quota). */
afterAll(() => pool.end());

let deps: Deps;
beforeAll(async () => {
  deps = await importDeps();
});

const HEADER = [
  "Room type",
  "Capacity",
  "Monthly rate",
  "Room number",
  "Bed code",
  "Block",
  "Floor",
  "Accessible",
];

async function site(label: string, plan: "business" | "free" = "business") {
  const org = await newOrg(label);
  await setPlan(org, plan);
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  const { propertyId } = await createProperty(
    org.ownerCtx,
    { name: `Inv ${label}`, code: `I${next()}`, address: "1 Test Road", mode: "pg" },
    inventoryDeps,
  );
  return { org, propertyId };
}

async function roomOf(
  org: Org,
  propertyId: string,
  name: string,
  capacity: number,
  number: string,
  codes?: string[],
) {
  const { roomTypeId } = await upsertRoomType(
    org.ownerCtx,
    { propertyId, name, capacity, amenities: [] },
    roomDeps,
  );
  return createRoom(
    org.ownerCtx,
    { propertyId, number, roomTypeId, ...(codes ? { bedCodes: codes } : {}) },
    roomDeps,
  );
}

const count = async (org: Org, table: string, where = "true") =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ n: number }>(
          sql.raw(`select count(*)::int as n from ${table} where ${where}`),
        )
      ).rows[0]!.n,
    database,
  );

describe("rooms and beds (AC8)", () => {
  // AC8
  it("dry-runs 7 rows to 6 valid and 1 exists, then creates types, rate cards, rooms and beds", async () => {
    const { org, propertyId } = await site("inv8");
    await roomOf(org, propertyId, "Legacy", 2, "X1", ["X1-A"]);
    const rows = [
      ["Double", "2", "8500", "N1", "N1-A", "North", "Ground", "no"],
      ["Double", "2", "8500", "N1", "N1-B", "North", "Ground", "no"],
      ["Triple", "3", "9,500.50", "N2", "N2-A", "North", "1", "yes"],
      ["Triple", "3", "9500.50", "N2", "N2-B", "North", "1", "yes"],
      ["Triple", "3", "9500.50", "N2", "N2-C", "North", "1", "yes"],
      ["Legacy", "2", "7000", "X1", "X1-A", "", "", ""],
      ["Legacy", "2", "7000", "X1", "X1-B", "", "", ""],
    ];
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "inventory",
      propertyId,
      bytes: csv(HEADER, rows),
    });
    const stored = await rowsOf(org.orgId, id);
    expect(stored.map((r) => r.outcome)).toEqual([
      "valid",
      "valid",
      "valid",
      "valid",
      "valid",
      "exists",
      "valid",
    ]);
    expect(stored[5]!.errors[0]!.code).toBe("EXISTS");
    expect((await batchRow(org.orgId, id)).counts).toMatchObject({
      valid: 6,
      exists: 1,
      invalid: 0,
    });
    const before = await count(org, "beds");

    const done = await committedBatch(org.ownerCtx, deps, id);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 6, skipped: 1, failed: 0 });
    expect(await count(org, "beds")).toBe(before + 6);
    expect(await count(org, "rooms", "number in ('N1','N2')")).toBe(2);
    expect(await count(org, "room_types", "name in ('Double','Triple')")).toBe(2);
    const rates = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ name: string; monthly_paise: string }>(sql`
            select t.name, c.monthly_paise::text from rate_cards c
              join room_types t on t.id = c.room_type_id
             where t.name in ('Double', 'Triple') order by t.name`)
        ).rows,
      database,
    );
    expect(rates).toEqual([
      { name: "Double", monthly_paise: "850000" },
      { name: "Triple", monthly_paise: "950050" },
    ]);
    // The new beds are in the existing room X1 and the new rooms, with blocks and floors by name.
    const placed = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{
            code: string;
            room: string;
            block: string | null;
            floor: string | null;
            accessible: boolean;
          }>(sql`
            select b.code, r.number as room, k.name as block, f.label as floor, r.accessible
              from beds b join rooms r on r.id = b.room_id
              left join blocks k on k.id = r.block_id left join floors f on f.id = r.floor_id
             where b.code like 'N%' or b.code like 'X1%' order by b.code`)
        ).rows,
      database,
    );
    expect(placed.map((p) => [p.code, p.room])).toEqual([
      ["N1-A", "N1"],
      ["N1-B", "N1"],
      ["N2-A", "N2"],
      ["N2-B", "N2"],
      ["N2-C", "N2"],
      ["X1-A", "X1"],
      ["X1-B", "X1"],
    ]);
    expect(placed.find((p) => p.code === "N2-A")).toMatchObject({
      block: "North",
      floor: "1",
      accessible: true,
    });
    // Each write has its usual audit row, with the batch id.
    const audited = async (action: string) =>
      (await auditRows(org.orgId, action)).filter((r) => r.after?.importBatchId === id);
    expect(await audited("room_type.created")).toHaveLength(2);
    expect(await audited("rate_card.created")).toHaveLength(2);
    expect(await audited("room.created")).toHaveLength(2);
    expect(await audited("bed.added")).toHaveLength(4);
    expect(await audited("block.created")).toHaveLength(1);
    expect(await audited("floor.created")).toHaveLength(2);
  });

  // AC8
  it("marks conflicting rows of one room, capacity out of range, a bed code twice, and an over-full room", async () => {
    const { org, propertyId } = await site("inv8b");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "inventory",
      propertyId,
      bytes: csv(HEADER, [
        ["Double", "2", "8500", "C1", "C1-A", "", "", ""],
        ["Single", "1", "9000", "C1", "C1-B", "", "", ""],
        ["Zero", "0", "5000", "Z1", "Z1-A", "", "", ""],
        ["Huge", "21", "5000", "H1", "H1-A", "", "", ""],
        ["Double", "2", "8500", "D1", "D1-A", "", "", ""],
        ["Double", "2", "8500", "D2", "D1-A", "", "", ""],
        ["Pair", "1", "100", "P1", "P1-A", "", "", ""],
        ["Pair", "1", "100", "P1", "P1-B", "", "", ""],
        ["Rate", "1", "abc", "R1", "R1-A", "", "", ""],
      ]),
    });
    const stored = await rowsOf(org.orgId, id);
    const codes = stored.map((r) => [r.outcome, r.errors.map((e) => e.code)]);
    expect(codes).toEqual([
      ["valid", []],
      ["invalid", ["CONFLICTING_ROOM"]],
      ["invalid", ["OUT_OF_RANGE"]],
      ["invalid", ["OUT_OF_RANGE"]],
      ["valid", []],
      ["invalid", ["DUPLICATE_IN_FILE"]],
      ["valid", []],
      ["invalid", ["OUT_OF_RANGE"]],
      ["invalid", ["INVALID_FORMAT"]],
    ]);
  });
});

describe("the plan's bed quota (AC9)", () => {
  // AC9
  it("marks every new bed PLAN_LIMIT_BEDS when the file adds more than the plan allows, and refuses the commit", async () => {
    const { org, propertyId } = await site("inv9", "free");
    await roomOf(org, propertyId, "Seven", 7, "S1");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "inventory",
      propertyId,
      bytes: csv(
        HEADER,
        [1, 2, 3, 4, 5].map((n) => ["Five", "5", "5000", "F1", `F1-${n}`, "", "", ""]),
      ),
    });
    const stored = await rowsOf(org.orgId, id);
    expect(stored.every((r) => r.outcome === "invalid")).toBe(true);
    expect(stored.every((r) => r.errors[0]!.code === "PLAN_LIMIT_BEDS")).toBe(true);
    expect((await batchRow(org.orgId, id)).counts).toMatchObject({ invalid: 5, valid: 0 });
    expect(await codeOf(commitImport(org.ownerCtx, { batchId: id }, deps))).toBe("PLAN_LIMIT_BEDS");
    expect(await count(org, "beds")).toBe(7);
  });

  // AC9
  it("creates beds only up to the quota when it shrinks between the dry run and the commit", async () => {
    const { org, propertyId } = await site("inv9b", "free");
    await roomOf(org, propertyId, "Seven", 7, "S1");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "inventory",
      propertyId,
      bytes: csv(
        HEADER,
        [1, 2, 3].map((n) => ["Three", "3", "5000", "T1", `T1-${n}`, "", "", ""]),
      ),
    });
    expect((await batchRow(org.orgId, id)).counts).toMatchObject({ valid: 3 });
    // Another request takes one of the three remaining beds.
    await roomOf(org, propertyId, "One", 1, "O1");
    expect(await count(org, "beds")).toBe(8);
    const done = await committedBatch(org.ownerCtx, deps, id);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 2, failed: 1, failedAtCommit: 1 });
    const stored = await rowsOf(org.orgId, id);
    expect(stored.map((r) => r.outcome)).toEqual(["valid", "valid", "invalid"]);
    expect(stored[2]!.errors[0]!.code).toBe("PLAN_LIMIT_BEDS");
    expect(await count(org, "beds")).toBe(10);
  });

  // AC8
  it("isolates a bed code taken between the dry run and the commit", async () => {
    const { org, propertyId } = await site("inv8c");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "inventory",
      propertyId,
      bytes: csv(HEADER, [
        ["Duo", "2", "5000", "B1", "B1-A", "", "", ""],
        ["Duo", "2", "5000", "B1", "B1-B", "", "", ""],
      ]),
    });
    await roomOf(org, propertyId, "Taken", 1, "TK", ["B1-B"]);
    const done = await committedBatch(org.ownerCtx, deps, id);
    expect(done.counts).toMatchObject({ created: 1, failed: 1 });
    const stored = await rowsOf(org.orgId, id);
    expect(stored.map((r) => r.outcome)).toEqual(["valid", "invalid"]);
    expect(stored[1]!.errors[0]!.code).toBe("BED_CODE_TAKEN");
  });
});
