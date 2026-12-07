import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holdBed } from "@/server/allocation";
import { beds } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { bedAllocatable, setBedCondition } from "@/server/inventory/conditions";
import { archiveProperty, createProperty } from "@/server/inventory/properties";
import { archiveBed, createRoom, listRooms, upsertRoomType } from "@/server/inventory/rooms";
import { allocDeps, newClock, newResident, TODAY } from "../support/allocation";
import {
  codeOf,
  database,
  deps,
  fieldErrorsOf,
  newOrg,
  newStaff,
  pool,
  roomDeps,
  type Org,
} from "../support/inventory";

/**
 * Bed conditions and allocatability against the real database as app_rw
 * (properties-and-inventory-04): AC8.
 */
afterAll(() => pool.end());

const base = { name: "Condition House", address: "1 Test Road", mode: "pg" as const };

describe("setBedCondition and bedAllocatable (AC8)", () => {
  let org: Org;
  let p1: string;
  let p2: string;
  let bedsP1: string[];
  let bedsP2: string[];

  async function property(code: string) {
    const { propertyId } = await createProperty(org.ownerCtx, { ...base, code }, deps);
    const { roomTypeId } = await upsertRoomType(
      org.ownerCtx,
      { propertyId, name: "Double", capacity: 4 },
      roomDeps,
    );
    const room = await createRoom(org.ownerCtx, { propertyId, number: "1", roomTypeId }, roomDeps);
    return { propertyId, bedIds: room.bedIds };
  }

  async function allocatable(bedId: string) {
    return withTenant(org.ownerCtx, (tx) => bedAllocatable(tx, bedId), database);
  }

  async function auditOf(bedId: string) {
    return withTenant(
      org.ownerCtx,
      async (tx) =>
        (
          await tx.execute<{
            actor_role: string;
            reason: string;
            before: unknown;
            after: unknown;
          }>(
            sql`select actor_role, reason, before, after from audit_log
                 where action = 'bed.condition_changed' and entity_id = ${bedId} order by id`,
          )
        ).rows,
      database,
    );
  }

  beforeAll(async () => {
    org = await newOrg("conditions");
    ({ propertyId: p1, bedIds: bedsP1 } = await property("CN-1"));
    ({ propertyId: p2, bedIds: bedsP2 } = await property("CN-2"));
  });

  it.each(["owner", "admin", "warden", "maintenance"] as const)(
    "%s can set a condition with a reason, audited with before and after",
    async (role) => {
      const bedId = bedsP1[["owner", "admin", "warden", "maintenance"].indexOf(role)]!;
      const ctx = role === "owner" ? org.ownerCtx : (await newStaff(org, role)).ctx;
      const result = await setBedCondition(
        ctx,
        { bedId, condition: "cleaning", reason: `Checked by ${role}` },
        deps,
      );
      expect(result).toEqual({ bedId, condition: "cleaning", changed: true });
      expect(await auditOf(bedId)).toEqual([
        {
          actor_role: role,
          reason: `Checked by ${role}`,
          before: { condition: "ready" },
          after: { condition: "cleaning" },
        },
      ]);
    },
  );

  it("an accountant can't (FORBIDDEN) and nothing changes", async () => {
    const accountant = await newStaff(org, "accountant");
    const bedId = bedsP2[0]!;
    expect(
      await codeOf(
        setBedCondition(accountant.ctx, { bedId, condition: "blocked", reason: "No" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect(await allocatable(bedId)).toBe(true);
    expect(await auditOf(bedId)).toEqual([]);
  });

  it("needs a reason and a known condition", async () => {
    const bedId = bedsP2[0]!;
    expect(
      await fieldErrorsOf(
        setBedCondition(org.ownerCtx, { bedId, condition: "blocked", reason: "  " }, deps),
      ),
    ).toEqual(["reason"]);
    expect(
      await fieldErrorsOf(
        setBedCondition(
          org.ownerCtx,
          { bedId, condition: "broken" as "blocked", reason: "x" },
          deps,
        ),
      ),
    ).toEqual(["condition"]);
  });

  it("a warden scoped to P1 can't touch a P2 bed (NOT_FOUND), nor another organisation's", async () => {
    const warden = await newStaff(org, "warden", [p1]);
    expect(
      await codeOf(
        setBedCondition(
          warden.ctx,
          { bedId: bedsP2[1]!, condition: "blocked", reason: "Out of scope" },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    const other = await newOrg("conditions-other");
    expect(
      await codeOf(
        setBedCondition(
          other.ownerCtx,
          { bedId: bedsP1[0]!, condition: "blocked", reason: "Foreign" },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(await allocatable(bedsP2[1]!)).toBe(true);
  });

  it("setting the condition a bed already has changes and records nothing", async () => {
    const bedId = bedsP2[2]!;
    const result = await setBedCondition(
      org.ownerCtx,
      { bedId, condition: "ready", reason: "Still fine" },
      deps,
    );
    expect(result.changed).toBe(false);
    expect(await auditOf(bedId)).toEqual([]);
  });

  // AC7 (TD25): real stays, no mock
  it("blocking a bed that has a live hold → BED_OCCUPIED; other conditions are allowed", async () => {
    const bedId = bedsP2[3]!;
    const clock = newClock();
    const clockDeps = { ...deps, clock };
    const roomClockDeps = { ...roomDeps, clock };
    const residentId = await newResident(org);
    await holdBed(
      org.ownerCtx,
      { residentId, bedId, startDate: TODAY, hours: 2 },
      allocDeps(clock),
    );
    expect(
      await codeOf(
        setBedCondition(org.ownerCtx, { bedId, condition: "blocked", reason: "Leak" }, clockDeps),
      ),
    ).toBe("BED_OCCUPIED");
    expect(await auditOf(bedId)).toEqual([]);
    expect(
      await codeOf(
        setBedCondition(org.ownerCtx, { bedId, condition: "cleaning", reason: "Clean" }, clockDeps),
      ),
    ).toBe("ok");
    // a held bed under cleaning shows the condition; the hold is still there
    const room = (await listRooms(org.ownerCtx, { propertyId: p2 }, clockDeps))[0]!;
    expect(room.beds.find((b) => b.id === bedId)).toMatchObject({
      condition: "cleaning",
      state: "cleaning",
    });
    expect(await codeOf(archiveBed(org.ownerCtx, { bedId, reason: "Gone" }, roomClockDeps))).toBe(
      "BED_OCCUPIED",
    );
    // the property can't be archived while a bed has a live hold
    expect(
      await codeOf(archiveProperty(org.ownerCtx, { propertyId: p2, reason: "Closed" }, clockDeps)),
    ).toBe("HAS_ACTIVE_STAYS");

    // after the hold expires the bed is free to block and archive again
    clock.advance(2 * 3_600_000);
    expect(
      await codeOf(
        setBedCondition(org.ownerCtx, { bedId, condition: "blocked", reason: "Leak" }, clockDeps),
      ),
    ).toBe("ok");
    expect(await codeOf(archiveBed(org.ownerCtx, { bedId, reason: "Gone" }, roomClockDeps))).toBe(
      "ok",
    );
  });

  // AC7: a block racing a hold on one bed never lets both succeed
  it("a block racing a hold on one bed: exactly one succeeds", async () => {
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      const room = await createRoom(
        org.ownerCtx,
        {
          propertyId: p1,
          number: `RACE-${attempt}`,
          roomTypeId: (await listRooms(org.ownerCtx, { propertyId: p1 }, deps))[0]!.roomTypeId,
          bedCodes: [`RACE-${attempt}-A`],
        },
        roomDeps,
      );
      const bedId = room.bedIds[0]!;
      const residentId = await newResident(org);
      // One clock for both sides, as in the test above: with the hold on the fixed test clock
      // and the block on the system clock, the hold looked expired once the real time passed
      // the fixed time plus an hour, and both succeeded.
      const clock = newClock();
      const [hold, block] = await Promise.all([
        codeOf(
          holdBed(
            org.ownerCtx,
            { residentId, bedId, startDate: TODAY, hours: 1 },
            allocDeps(clock),
          ),
        ),
        codeOf(
          setBedCondition(
            org.ownerCtx,
            { bedId, condition: "blocked", reason: "Race" },
            { ...deps, clock },
          ),
        ),
      ]);
      expect([hold, block].filter((code) => code === "ok")).toHaveLength(1);
      expect(hold === "ok" ? block : hold).toMatch(/^(BED_OCCUPIED|BED_NOT_SELLABLE)$/);
      outcomes.push(hold === "ok" ? "hold" : "block");
    }
    expect(outcomes).toHaveLength(6);
  });

  it("bedAllocatable truth table: ready only", async () => {
    const [ready, cleaning, maintenance, blocked, archived] = bedsP1.length
      ? await (async () => {
          const room = await createRoom(
            org.ownerCtx,
            {
              propertyId: p1,
              number: "TT",
              roomTypeId: (await listRooms(org.ownerCtx, { propertyId: p1 }, deps))[0]!.roomTypeId,
              bedCodes: ["TT-1", "TT-2", "TT-3", "TT-4", "TT-5"],
              confirmOverCapacity: true,
            },
            roomDeps,
          );
          return room.bedIds;
        })()
      : [];
    await setBedCondition(
      org.ownerCtx,
      { bedId: cleaning!, condition: "cleaning", reason: "t" },
      deps,
    );
    await setBedCondition(
      org.ownerCtx,
      { bedId: maintenance!, condition: "maintenance", reason: "t" },
      deps,
    );
    await setBedCondition(
      org.ownerCtx,
      { bedId: blocked!, condition: "blocked", reason: "t" },
      deps,
    );
    await archiveBed(org.ownerCtx, { bedId: archived!, reason: "t" }, roomDeps);

    expect(await allocatable(ready!)).toBe(true);
    expect(await allocatable(cleaning!)).toBe(false);
    expect(await allocatable(maintenance!)).toBe(false);
    expect(await allocatable(blocked!)).toBe(false);
    expect(await allocatable(archived!)).toBe(false);
    // back to ready: allocatable again
    await setBedCondition(
      org.ownerCtx,
      { bedId: blocked!, condition: "ready", reason: "fixed" },
      deps,
    );
    expect(await allocatable(blocked!)).toBe(true);
  });

  it("a bed that doesn't exist, or belongs to another organisation, is not allocatable", async () => {
    expect(await allocatable("00000000-0000-4000-8000-000000000000")).toBe(false);
    const other = await newOrg("conditions-foreign");
    const foreign = await withTenant(
      other.ownerCtx,
      (tx) => bedAllocatable(tx, bedsP1[0]!),
      database,
    );
    expect(foreign).toBe(false);
  });

  it("an archived property: no bed is allocatable and conditions can't change", async () => {
    const closing = await property("CN-3");
    expect(await allocatable(closing.bedIds[0]!)).toBe(true);
    await archiveProperty(org.ownerCtx, { propertyId: closing.propertyId, reason: "Closed" }, deps);
    for (const bedId of closing.bedIds) expect(await allocatable(bedId)).toBe(false);
    expect(
      await codeOf(
        setBedCondition(
          org.ownerCtx,
          { bedId: closing.bedIds[0]!, condition: "blocked", reason: "x" },
          deps,
        ),
      ),
    ).toBe("INVALID_TRANSITION");
  });

  it("an archived bed can't change condition", async () => {
    const bedId = bedsP2[0]!;
    await archiveBed(org.ownerCtx, { bedId, reason: "Scrapped" }, roomDeps);
    expect(
      await codeOf(
        setBedCondition(org.ownerCtx, { bedId, condition: "blocked", reason: "x" }, deps),
      ),
    ).toBe("INVALID_TRANSITION");
    const [row] = await withTenant(
      org.ownerCtx,
      (tx) => tx.select({ condition: beds.condition }).from(beds).where(eq(beds.id, bedId)),
      database,
    );
    expect(row!.condition).toBe("ready");
  });
});
