import { and, count, eq, isNull } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { beds, properties } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty, createProperty } from "@/server/inventory/properties";
import { addBeds, archiveBed, createRoom, upsertRoomType } from "@/server/inventory/rooms";
import {
  codeOf,
  database,
  deps,
  newOrg,
  pool,
  roomDeps,
  setPlan,
  type Org,
} from "../support/inventory";

/**
 * Atomic quota checks on properties and beds (subscriptions-and-support-02, AC3), against the
 * real database as app_rw on an 8-connection pool, so concurrent calls really race.
 */
afterAll(() => pool.end());

const base = { name: "Quota House", address: "1 Test Road", mode: "pg" as const };

async function freeOrg(label: string): Promise<Org> {
  const org = await newOrg(label);
  await setPlan(org, "free");
  return org;
}

const property = async (org: Org, code: string) =>
  (await createProperty(org.ownerCtx, { ...base, code }, deps)).propertyId;

async function roomType(org: Org, propertyId: string, name = "Big") {
  return (
    await upsertRoomType(org.ownerCtx, { propertyId, name, capacity: 20, amenities: [] }, roomDeps)
  ).roomTypeId;
}

const room = (org: Org, propertyId: string, typeId: string, number: string, beds: string[]) =>
  createRoom(org.ownerCtx, { propertyId, roomTypeId: typeId, number, bedCodes: beds }, roomDeps);

const codes = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

async function counts(org: Org) {
  return withTenant(
    org,
    async (tx) => ({
      beds: (
        await tx
          .select({ n: count() })
          .from(beds)
          .where(and(eq(beds.orgId, org.orgId), isNull(beds.archivedAt)))
      )[0]!.n,
      properties: (
        await tx.select({ n: count() }).from(properties).where(eq(properties.orgId, org.orgId))
      )[0]!.n,
    }),
    database,
  );
}

describe("property quota (AC3)", () => {
  it("Free allows one property: the second → PLAN_LIMIT_PROPERTIES, nothing created", async () => {
    const org = await freeOrg("q-prop");
    await property(org, "P-1");
    expect(await codeOf(createProperty(org.ownerCtx, { ...base, code: "P-2" }, deps))).toBe(
      "PLAN_LIMIT_PROPERTIES",
    );
    expect((await counts(org)).properties).toBe(1);
  });

  it("an archived property doesn't count; after changing plan the write succeeds", async () => {
    const org = await freeOrg("q-prop-arch");
    const first = await property(org, "P-1");
    expect(await codeOf(createProperty(org.ownerCtx, { ...base, code: "P-2" }, deps))).toBe(
      "PLAN_LIMIT_PROPERTIES",
    );
    await archiveProperty(org.ownerCtx, { propertyId: first, reason: "closed" }, deps);
    expect(await codeOf(createProperty(org.ownerCtx, { ...base, code: "P-2" }, deps))).toBe("ok");
    expect(await codeOf(createProperty(org.ownerCtx, { ...base, code: "P-3" }, deps))).toBe(
      "PLAN_LIMIT_PROPERTIES",
    );
    await setPlan(org, "professional");
    expect(await codeOf(createProperty(org.ownerCtx, { ...base, code: "P-3" }, deps))).toBe("ok");
  });
});

describe("bed quota (AC3)", () => {
  it("the 11th bed via createRoom → PLAN_LIMIT_BEDS and nothing is created", async () => {
    const org = await freeOrg("q-bed-room");
    const p = await property(org, "B-1");
    const type = await roomType(org, p);
    await room(org, p, type, "1", codes("a", 10));
    expect((await counts(org)).beds).toBe(10);
    expect(await codeOf(room(org, p, type, "2", ["x"]))).toBe("PLAN_LIMIT_BEDS");
    const after = await counts(org);
    expect(after.beds).toBe(10);
    // The room insert rolled back with it: its number is free again.
    await setPlan(org, "starter");
    expect(await codeOf(room(org, p, type, "2", ["x"]))).toBe("ok");
  });

  it("the 11th bed via addBeds → PLAN_LIMIT_BEDS; a bigger batch than what is left too", async () => {
    const org = await freeOrg("q-bed-add");
    const p = await property(org, "B-1");
    const type = await roomType(org, p);
    const { roomId } = await room(org, p, type, "1", codes("a", 9));
    expect(
      await codeOf(
        addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["b1", "b2"] }, roomDeps),
      ),
    ).toBe("PLAN_LIMIT_BEDS");
    expect((await counts(org)).beds).toBe(9);
    expect(
      await codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["b1"] }, roomDeps)),
    ).toBe("ok");
    expect(
      await codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["b2"] }, roomDeps)),
    ).toBe("PLAN_LIMIT_BEDS");
  });

  it("4 concurrent addBeds around the limit never exceed it", async () => {
    const org = await freeOrg("q-race");
    const p = await property(org, "R-1");
    const type = await roomType(org, p);
    // Four rooms of two beds: 8 of 10 used. Different rooms, so only the subscription lock
    // (not the room lock) serialises the four writes.
    const roomIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      roomIds.push((await room(org, p, type, `${i + 1}`, codes(`r${i}-`, 2))).roomId);
    }
    const outcomes = await Promise.all(
      roomIds.map((roomId, i) =>
        codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: [`new-${i}`] }, roomDeps)),
      ),
    );
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(2);
    expect(outcomes.filter((o) => o === "PLAN_LIMIT_BEDS")).toHaveLength(2);
    expect((await counts(org)).beds).toBe(10);
  });

  it("archived beds don't count; after changing plan the same write succeeds", async () => {
    const org = await freeOrg("q-bed-arch");
    const p = await property(org, "A-1");
    const type = await roomType(org, p);
    const { roomId, bedIds } = await room(org, p, type, "1", codes("a", 10));
    expect(
      await codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["n1"] }, roomDeps)),
    ).toBe("PLAN_LIMIT_BEDS");
    await archiveBed(org.ownerCtx, { bedId: bedIds[0]!, reason: "broken" }, roomDeps);
    expect(
      await codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["n1"] }, roomDeps)),
    ).toBe("ok");
    expect(
      await codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["n2"] }, roomDeps)),
    ).toBe("PLAN_LIMIT_BEDS");
    await setPlan(org, "starter");
    expect(
      await codeOf(addBeds(org.ownerCtx, { propertyId: p, roomId, bedCodes: ["n2"] }, roomDeps)),
    ).toBe("ok");
  });

  it("another organisation's usage never counts against this one", async () => {
    const a = await freeOrg("q-iso-a");
    const b = await freeOrg("q-iso-b");
    const pa = await property(a, "I-1");
    await room(a, pa, await roomType(a, pa), "1", codes("a", 10));
    const pb = await property(b, "I-1");
    expect(await codeOf(room(b, pb, await roomType(b, pb), "1", codes("b", 10)))).toBe("ok");
  });
});
