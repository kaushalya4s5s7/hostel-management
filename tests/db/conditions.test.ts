import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { beds } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { bedAllocatable, setBedCondition } from "@/server/inventory/conditions";
import { archiveProperty, createProperty } from "@/server/inventory/properties";
import { archiveBed, createRoom, listRooms, upsertRoomType } from "@/server/inventory/rooms";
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
 * Until feature 4 adds stays, `staysByBed` returns nothing; this file stands in for it so the
 * BED_OCCUPIED refusals (block, archive) are proved now. The ids in `occupied` have a stay.
 */
const occupied = vi.hoisted(() => new Set<string>());
vi.mock("@/server/inventory/stays", () => ({
  staysByBed: async (_tx: unknown, ids: readonly string[]) =>
    new Map(
      ids.filter((id) => occupied.has(id)).map((id) => [id, { bedId: id, kind: "occupied" }]),
    ),
  propertyHasActiveStays: async () => false,
}));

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

  it("blocking a bed that has a stay → BED_OCCUPIED; other conditions are allowed", async () => {
    const bedId = bedsP2[3]!;
    occupied.add(bedId);
    try {
      expect(
        await codeOf(
          setBedCondition(org.ownerCtx, { bedId, condition: "blocked", reason: "Leak" }, deps),
        ),
      ).toBe("BED_OCCUPIED");
      expect(await auditOf(bedId)).toEqual([]);
      expect(
        await codeOf(
          setBedCondition(org.ownerCtx, { bedId, condition: "cleaning", reason: "Clean" }, deps),
        ),
      ).toBe("ok");
      // an occupied bed shows as occupied whatever its condition
      const room = (await listRooms(org.ownerCtx, { propertyId: p2 }, deps))[0]!;
      expect(room.beds.find((b) => b.id === bedId)).toMatchObject({
        condition: "cleaning",
        state: "occupied",
      });
      expect(await codeOf(archiveBed(org.ownerCtx, { bedId, reason: "Gone" }, roomDeps))).toBe(
        "BED_OCCUPIED",
      );
    } finally {
      occupied.delete(bedId);
    }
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
