import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { beds } from "@/server/db/schema";
import { archiveProperty, createProperty, listProperties } from "@/server/inventory/properties";
import {
  addBeds,
  archiveBed,
  createRoom,
  currentRate,
  listRooms,
  setRateCard,
  upsertRoomType,
} from "@/server/inventory/rooms";
import { upsertBlock } from "@/server/inventory/structure";
import {
  codeOf,
  database,
  deps,
  fieldErrorsOf,
  newOrg,
  setPlan,
  newStaff,
  pool,
  roomDeps,
  type Org,
} from "../support/inventory";

/**
 * Room types, rate cards, rooms and beds against the real database as app_rw
 * (properties-and-inventory-03): AC6 (default bed codes, one transaction, *_TAKEN, current rate
 * in the property's time zone, RATE_DATE_TAKEN, concurrency), AC7 (over capacity, archive bed)
 * and AC3 (the counts equal a direct count of the beds, totals equal their sums).
 */
afterAll(() => pool.end());

const base = { name: "Rooms House", address: "1 Test Road", mode: "pg" as const };

async function newProperty(org: Org, code: string, timezone?: string) {
  const { propertyId } = await createProperty(
    org.ownerCtx,
    { ...base, code, ...(timezone ? { timezone } : {}) },
    deps,
  );
  return propertyId;
}

async function newType(org: Org, propertyId: string, name = "Triple", capacity = 3) {
  const { roomTypeId } = await upsertRoomType(
    org.ownerCtx,
    { propertyId, name, capacity, amenities: ["AC"] },
    roomDeps,
  );
  return roomTypeId;
}

/** Beds and rooms of a property exactly as the database holds them (admin view via the tenant). */
async function directCounts(org: Org, propertyId: string) {
  return withTenant(
    org.ownerCtx,
    async (tx) => {
      const rows = (
        await tx.execute<{ rooms: string; beds: string; physical: string; sellable: string }>(
          sql`select (select count(*) from rooms where property_id = ${propertyId}) as rooms,
                     (select count(*) from beds where property_id = ${propertyId}) as beds,
                     (select count(*) from beds where property_id = ${propertyId}
                        and archived_at is null) as physical,
                     (select count(*) from beds b join properties p on p.id = b.property_id
                       where b.property_id = ${propertyId} and b.archived_at is null
                         and b.condition = 'ready' and p.status = 'active') as sellable`,
        )
      ).rows[0]!;
      return {
        rooms: Number(rows.rooms),
        beds: Number(rows.beds),
        physical: Number(rows.physical),
        sellable: Number(rows.sellable),
      };
    },
    database,
  );
}

describe("rooms and beds (AC6)", () => {
  let org: Org;
  let property: string;
  let triple: string;
  beforeAll(async () => {
    org = await newOrg("rooms");
    property = await newProperty(org, "RM-1");
    triple = await newType(org, property);
  });

  it("creates room 101 with beds 101-A, 101-B, 101-C from the type's capacity", async () => {
    const { roomId, bedIds } = await createRoom(
      org.ownerCtx,
      { propertyId: property, number: "101", roomTypeId: triple },
      roomDeps,
    );
    expect(bedIds).toHaveLength(3);
    const room = (await listRooms(org.ownerCtx, { propertyId: property }, deps)).find(
      (r) => r.id === roomId,
    );
    expect(room?.beds.map((b) => b.code)).toEqual(["101-A", "101-B", "101-C"]);
    expect(room?.beds.every((b) => b.condition === "ready")).toBe(true);
  });

  it("takes edited bed codes", async () => {
    await createRoom(
      org.ownerCtx,
      { propertyId: property, number: "103", roomTypeId: triple, bedCodes: ["Lower", "Upper"] },
      roomDeps,
    );
    const room = (await listRooms(org.ownerCtx, { propertyId: property }, deps)).find(
      (r) => r.number === "103",
    );
    expect(room?.beds.map((b) => b.code).sort()).toEqual(["Lower", "Upper"]);
  });

  it("refuses a duplicate room number with ROOM_NUMBER_TAKEN", async () => {
    expect(
      await codeOf(
        createRoom(
          org.ownerCtx,
          { propertyId: property, number: "101", roomTypeId: triple, bedCodes: ["X1"] },
          roomDeps,
        ),
      ),
    ).toBe("ROOM_NUMBER_TAKEN");
  });

  it("a bed code already used → BED_CODE_TAKEN, and nothing is created (one transaction)", async () => {
    const before = await directCounts(org, property);
    expect(
      await codeOf(
        createRoom(
          org.ownerCtx,
          {
            propertyId: property,
            number: "102",
            roomTypeId: triple,
            bedCodes: ["102-A", "101-B", "102-C"],
          },
          roomDeps,
        ),
      ),
    ).toBe("BED_CODE_TAKEN");
    expect(await directCounts(org, property)).toEqual(before);
    // the number is free again: no room 102 was left behind
    expect(
      await codeOf(
        createRoom(
          org.ownerCtx,
          { propertyId: property, number: "102", roomTypeId: triple },
          roomDeps,
        ),
      ),
    ).toBe("ok");
  });

  it("the same bed code is fine in another property", async () => {
    const other = await newProperty(org, "RM-2");
    const type = await newType(org, other);
    expect(
      await codeOf(
        createRoom(org.ownerCtx, { propertyId: other, number: "101", roomTypeId: type }, roomDeps),
      ),
    ).toBe("ok");
  });

  it("two concurrent createRoom calls with the same number: one wins, one ROOM_NUMBER_TAKEN", async () => {
    const results = await Promise.all(
      ["A", "B"].map((tag) =>
        codeOf(
          createRoom(
            org.ownerCtx,
            {
              propertyId: property,
              number: "CC1",
              roomTypeId: triple,
              bedCodes: [`CC1-${tag}`],
            },
            roomDeps,
          ),
        ),
      ),
    );
    expect(results.sort()).toEqual(["ROOM_NUMBER_TAKEN", "ok"]);
    const rooms = await listRooms(org.ownerCtx, { propertyId: property }, deps);
    expect(rooms.filter((r) => r.number === "CC1")).toHaveLength(1);
  });

  it("two concurrent createRoom calls with the same bed code: one wins, one BED_CODE_TAKEN", async () => {
    const results = await Promise.all(
      ["D1", "D2"].map((number) =>
        codeOf(
          createRoom(
            org.ownerCtx,
            { propertyId: property, number, roomTypeId: triple, bedCodes: ["SHARED"] },
            roomDeps,
          ),
        ),
      ),
    );
    expect(results.sort()).toEqual(["BED_CODE_TAKEN", "ok"]);
    const rooms = await listRooms(org.ownerCtx, { propertyId: property }, deps);
    expect(rooms.filter((r) => ["D1", "D2"].includes(r.number))).toHaveLength(1);
  });

  it("refuses a room type, block or floor of another property (NOT_FOUND)", async () => {
    const other = await newProperty(org, "RM-3");
    const foreignType = await newType(org, other, "Single", 1);
    const { blockId } = await upsertBlock(org.ownerCtx, { propertyId: other, name: "Z" }, deps);
    expect(
      await codeOf(
        createRoom(
          org.ownerCtx,
          { propertyId: property, number: "FT1", roomTypeId: foreignType },
          roomDeps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        createRoom(
          org.ownerCtx,
          { propertyId: property, number: "FT2", roomTypeId: triple, blockId },
          roomDeps,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  it("is for inventory.manage", async () => {
    const warden = await newStaff(org, "warden");
    expect(
      await codeOf(
        createRoom(
          warden.ctx,
          { propertyId: property, number: "W1", roomTypeId: triple },
          roomDeps,
        ),
      ),
    ).toBe("FORBIDDEN");
  });

  it("caps the capacity and the beds at MAX_BEDS_PER_ROOM", async () => {
    const limits = { MAX_BEDS_PER_ROOM: 4 };
    expect(
      await fieldErrorsOf(
        upsertRoomType(
          org.ownerCtx,
          { propertyId: property, name: "Dorm", capacity: 6, amenities: [] },
          { database, limits },
        ),
      ),
    ).toEqual(["capacity"]);
    expect(
      await fieldErrorsOf(
        createRoom(
          org.ownerCtx,
          {
            propertyId: property,
            number: "BIG",
            roomTypeId: triple,
            bedCodes: ["B1", "B2", "B3", "B4", "B5"],
            confirmOverCapacity: true,
          },
          { database, limits },
        ),
      ),
    ).toEqual(["bedCodes"]);
  });
});

describe("rate cards (AC6)", () => {
  let org: Org;
  beforeAll(async () => {
    org = await newOrg("rates");
    await setPlan(org, "business");
  });

  it("the current rate is the latest card on or before today, in the property's time zone", async () => {
    // 2026-12-07 20:00 UTC is already 2026-12-08 in Kolkata and still the 7th in New York.
    const clock = fakeClock("2026-12-07T20:00:00Z");
    const kolkata = await newProperty(org, "TZ-IN", "Asia/Kolkata");
    const newYork = await newProperty(org, "TZ-US", "America/New_York");
    for (const propertyId of [kolkata, newYork]) {
      const roomTypeId = await newType(org, propertyId, "Double", 2);
      await setRateCard(
        org.ownerCtx,
        {
          propertyId,
          roomTypeId,
          monthlyRupees: 7000,
          depositRupees: 14000,
          effectiveFrom: "2026-01-01",
        },
        roomDeps,
      );
      await setRateCard(
        org.ownerCtx,
        {
          propertyId,
          roomTypeId,
          monthlyRupees: 8500.5,
          depositRupees: 17000,
          effectiveFrom: "2026-12-08",
        },
        roomDeps,
      );
      await setRateCard(
        org.ownerCtx,
        {
          propertyId,
          roomTypeId,
          monthlyRupees: 9999,
          depositRupees: 1,
          effectiveFrom: "2027-06-01",
        },
        roomDeps,
      );
      const rate = await currentRate(org.ownerCtx, { propertyId, roomTypeId }, { database, clock });
      if (propertyId === kolkata) {
        expect(rate).toMatchObject({ effectiveFrom: "2026-12-08", monthlyPaise: 850050 });
      } else {
        expect(rate).toMatchObject({ effectiveFrom: "2026-01-01", monthlyPaise: 700000 });
      }
    }
  });

  it("no card yet: no current rate", async () => {
    const propertyId = await newProperty(org, "NR-1");
    const roomTypeId = await newType(org, propertyId, "Single", 1);
    expect(await currentRate(org.ownerCtx, { propertyId, roomTypeId }, deps)).toBeNull();
  });

  it("a second card for the same date → RATE_DATE_TAKEN", async () => {
    const propertyId = await newProperty(org, "RD-1");
    const roomTypeId = await newType(org, propertyId, "Single", 1);
    const card = { propertyId, roomTypeId, monthlyRupees: 5000, depositRupees: 5000 };
    await setRateCard(org.ownerCtx, { ...card, effectiveFrom: "2026-03-01" }, roomDeps);
    expect(
      await codeOf(setRateCard(org.ownerCtx, { ...card, effectiveFrom: "2026-03-01" }, roomDeps)),
    ).toBe("RATE_DATE_TAKEN");
  });

  it("rejects negative amounts", async () => {
    const propertyId = await newProperty(org, "NG-1");
    const roomTypeId = await newType(org, propertyId, "Single", 1);
    expect(
      await fieldErrorsOf(
        setRateCard(
          org.ownerCtx,
          {
            propertyId,
            roomTypeId,
            monthlyRupees: -1,
            depositRupees: 0,
            effectiveFrom: "2026-03-01",
          },
          roomDeps,
        ),
      ),
    ).toEqual(["monthlyRupees"]);
  });
});

describe("adding and archiving beds (AC7) and the counts (AC3)", () => {
  let org: Org;
  let property: string;
  let roomId: string;
  let bedIds: string[];
  beforeAll(async () => {
    org = await newOrg("beds");
    property = await newProperty(org, "BD-1");
    const type = await newType(org, property, "Double", 2);
    ({ roomId, bedIds } = await createRoom(
      org.ownerCtx,
      { propertyId: property, number: "201", roomTypeId: type },
      roomDeps,
    ));
  });

  it("adding beds beyond the type's capacity needs a confirmation", async () => {
    expect(
      await fieldErrorsOf(
        addBeds(org.ownerCtx, { propertyId: property, roomId, bedCodes: ["201-C"] }, roomDeps),
      ),
    ).toEqual(["confirmOverCapacity"]);
    expect(
      await codeOf(
        addBeds(
          org.ownerCtx,
          { propertyId: property, roomId, bedCodes: ["201-C"], confirmOverCapacity: true },
          roomDeps,
        ),
      ),
    ).toBe("ok");
    const room = (await listRooms(org.ownerCtx, { propertyId: property }, deps)).find(
      (r) => r.id === roomId,
    );
    expect(room?.beds).toHaveLength(3);
    expect(room!.beds.length - room!.capacity).toBe(1);
  });

  it("a duplicate code in addBeds → BED_CODE_TAKEN, nothing added", async () => {
    const before = await directCounts(org, property);
    expect(
      await codeOf(
        addBeds(
          org.ownerCtx,
          { propertyId: property, roomId, bedCodes: ["201-X", "201-A"], confirmOverCapacity: true },
          roomDeps,
        ),
      ),
    ).toBe("BED_CODE_TAKEN");
    expect(await directCounts(org, property)).toEqual(before);
  });

  it("archiving a bed with a reason removes it from counts and the rooms list, keeps the row and audits it", async () => {
    const listBefore = await listProperties(org.ownerCtx, {}, deps);
    const physicalBefore = listBefore.properties.find((p) => p.id === property)!.physicalBeds;
    const bedId = bedIds[0]!;
    await archiveBed(org.ownerCtx, { bedId, reason: "Broken frame, scrapped" }, roomDeps);

    const listAfter = await listProperties(org.ownerCtx, {}, deps);
    expect(listAfter.properties.find((p) => p.id === property)!.physicalBeds).toBe(
      physicalBefore - 1,
    );
    const room = (await listRooms(org.ownerCtx, { propertyId: property }, deps)).find(
      (r) => r.id === roomId,
    );
    expect(room?.beds.map((b) => b.id)).not.toContain(bedId);
    const kept = await withTenant(
      org.ownerCtx,
      (tx) => tx.select({ archivedAt: beds.archivedAt }).from(beds).where(eq(beds.id, bedId)),
      database,
    );
    expect(kept[0]!.archivedAt).not.toBeNull();
    const audit = await withTenant(
      org.ownerCtx,
      async (tx) =>
        (
          await tx.execute<{ reason: string }>(
            sql`select reason from audit_log where action = 'bed.archived' and entity_id = ${bedId}`,
          )
        ).rows,
      database,
    );
    expect(audit).toEqual([{ reason: "Broken frame, scrapped" }]);
    // archiving twice is refused, and the code stays reserved
    expect(await codeOf(archiveBed(org.ownerCtx, { bedId, reason: "again" }, roomDeps))).toBe(
      "INVALID_TRANSITION",
    );
  });

  it("archiving needs a reason and inventory.manage", async () => {
    const bedId = bedIds[1]!;
    expect(await fieldErrorsOf(archiveBed(org.ownerCtx, { bedId, reason: " " }, roomDeps))).toEqual(
      ["reason"],
    );
    const warden = await newStaff(org, "warden");
    expect(await codeOf(archiveBed(warden.ctx, { bedId, reason: "No" }, roomDeps))).toBe(
      "FORBIDDEN",
    );
  });

  it("the property rows equal a direct count of the beds, and the totals equal their sums (AC3)", async () => {
    // a second property, and a bed that isn't ready (set directly: conditions come in ticket 04)
    const second = await newProperty(org, "BD-2");
    const type = await newType(org, second, "Single", 1);
    const { bedIds: secondBeds } = await createRoom(
      org.ownerCtx,
      { propertyId: second, number: "1", roomTypeId: type },
      roomDeps,
    );
    await createRoom(org.ownerCtx, { propertyId: second, number: "2", roomTypeId: type }, roomDeps);
    await withTenant(
      org.ownerCtx,
      (tx) => tx.update(beds).set({ condition: "blocked" }).where(eq(beds.id, secondBeds[0]!)),
      database,
    );

    const list = await listProperties(org.ownerCtx, {}, deps);
    for (const row of list.properties) {
      const direct = await directCounts(org, row.id);
      expect({ physical: row.physicalBeds, sellable: row.sellableBeds }).toEqual({
        physical: direct.physical,
        sellable: direct.sellable,
      });
    }
    const secondRow = list.properties.find((p) => p.id === second)!;
    expect(secondRow).toMatchObject({ physicalBeds: 2, sellableBeds: 1 });
    expect(list.totals.physicalBeds).toBe(list.properties.reduce((n, p) => n + p.physicalBeds, 0));
    expect(list.totals.sellableBeds).toBe(list.properties.reduce((n, p) => n + p.sellableBeds, 0));
    expect(list.totals.physicalBeds).toBeGreaterThan(0);
  });

  it("an archived property has no sellable beds but keeps its physical ones", async () => {
    const closing = await newProperty(org, "BD-3");
    const type = await newType(org, closing, "Single", 1);
    await createRoom(
      org.ownerCtx,
      { propertyId: closing, number: "1", roomTypeId: type },
      roomDeps,
    );
    await archiveProperty(org.ownerCtx, { propertyId: closing, reason: "Closed" }, deps);
    const row = (
      await listProperties(org.ownerCtx, { includeArchived: true }, deps)
    ).properties.find((p) => p.id === closing)!;
    expect(row).toMatchObject({ physicalBeds: 1, sellableBeds: 0 });
    // and every room write is refused
    expect(
      await codeOf(
        createRoom(org.ownerCtx, { propertyId: closing, number: "2", roomTypeId: type }, roomDeps),
      ),
    ).toBe("INVALID_TRANSITION");
  });
});
