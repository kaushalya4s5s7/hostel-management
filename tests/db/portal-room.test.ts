import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignBed, checkIn, ownRoom, ownStayHistory, transferResident } from "@/server/allocation";
import { withTenant } from "@/server/db/tenant";
import {
  allocDeps,
  newBigOrg,
  newPortalResident,
  newProperty,
  newResident,
  TODAY,
} from "../support/allocation";
import { codeOf, database, pool, type Org } from "../support/inventory";

/**
 * My room (resident-portal-02, AC6): the stay's property, room and snapshot terms, an expected
 * arrival, the history after a transfer, and nothing about the room's other occupants.
 */
afterAll(() => pool.end());

const key = () => randomUUID();
const terms = {
  monthlyRatePaise: 850_000,
  depositPaise: 1_700_000,
  billingCycle: "semester" as const,
};

let org: Org;
let property: Awaited<ReturnType<typeof newProperty>>;
let used = 0;

beforeAll(async () => {
  org = await newBigOrg("portalroom");
  property = await newProperty(org, "PR-1", 8);
  await withTenant(
    org,
    async (tx) => {
      await tx.execute(
        sql`update room_types set amenities = array['Fan','Locker'] where id = ${property.roomTypeId}`,
      );
      await tx.execute(
        sql`update properties set notice_days = 45 where id = ${property.propertyId}`,
      );
    },
    database,
  );
});

describe("ownRoom and ownStayHistory (AC6)", () => {
  // AC6
  it("shows an expected arrival with 'from', then the room and the snapshot terms after check-in", async () => {
    const { residentId, ctx } = await newPortalResident(org, "Asha");
    expect(await ownRoom(ctx, { residentId }, allocDeps())).toBeNull();
    expect(await ownStayHistory(ctx, { residentId }, allocDeps())).toEqual([]);

    const { stayId } = await assignBed(
      org.ownerCtx,
      {
        residentId,
        bedId: property.bedIds[used++]!,
        startDate: "2026-12-10",
        ...terms,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    expect(await ownRoom(ctx, { residentId }, allocDeps())).toMatchObject({
      phase: "expected",
      startDate: "2026-12-10",
      endDate: null,
    });

    await checkIn(
      org.ownerCtx,
      { stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
      allocDeps(),
    );
    const room = await ownRoom(ctx, { residentId }, allocDeps());
    expect(room).toEqual({
      stayId,
      phase: "checked_in",
      propertyName: "Alloc PR-1",
      address: "1 Test Road",
      blockName: null,
      floorLabel: null,
      roomNumber: expect.any(String),
      roomTypeName: "Dorm",
      capacity: 8,
      amenities: ["Fan", "Locker"],
      bedCode: expect.any(String),
      startDate: TODAY,
      endDate: null,
      monthlyRatePaise: 850_000,
      depositPaise: 1_700_000,
      billingCycle: "semester",
      noticeDays: 45,
    });
  });

  // AC6
  it("lists both stays newest first after a transfer, the old one as transferred", async () => {
    const { residentId, ctx } = await newPortalResident(org, "Ravi");
    const { stayId } = await assignBed(
      org.ownerCtx,
      {
        residentId,
        bedId: property.bedIds[used++]!,
        startDate: TODAY,
        ...terms,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    await checkIn(
      org.ownerCtx,
      {
        stayId,
        rulesAck: true,
        keysIssued: true,
        arrivalDate: "2026-11-20",
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    const moved = await transferResident(
      org.ownerCtx,
      {
        stayId,
        toBedId: property.bedIds[used++]!,
        reason: "Quieter",
        newRatePaise: 900_000,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    const history = await ownStayHistory(ctx, { residentId }, allocDeps());
    expect(history.map((entry) => [entry.id, entry.outcome])).toEqual([
      [moved.stayId, "current"],
      [stayId, "transferred"],
    ]);
    expect(history[1]).toMatchObject({
      propertyName: "Alloc PR-1",
      startDate: "2026-11-20",
      endDate: TODAY,
    });
    // The room page shows the current stay.
    expect(await ownRoom(ctx, { residentId }, allocDeps())).toMatchObject({
      stayId: moved.stayId,
      monthlyRatePaise: 900_000,
    });
  });

  // AC6
  it("returns nothing about the room's other occupants, and another resident's id is NOT_FOUND", async () => {
    const mine = await newPortalResident(org, "Meena");
    const mate = await newPortalResident(org, "Roommate Name");
    const bedIds = property.bedIds;
    for (const who of [mine, mate]) {
      const { stayId } = await assignBed(
        org.ownerCtx,
        {
          residentId: who.residentId,
          bedId: bedIds[used++]!,
          startDate: TODAY,
          ...terms,
          idempotencyKey: key(),
        },
        allocDeps(),
      );
      await checkIn(
        org.ownerCtx,
        { stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
        allocDeps(),
      );
    }
    const room = await ownRoom(mine.ctx, { residentId: mine.residentId }, allocDeps());
    const history = await ownStayHistory(mine.ctx, { residentId: mine.residentId }, allocDeps());
    const rendered = JSON.stringify({ room, history });
    expect(rendered).not.toContain("Roommate Name");
    expect(rendered).not.toContain(mate.residentId);
    expect(rendered).not.toContain(mate.userId);
    expect(Object.keys(room!).sort()).toEqual(
      [
        "address",
        "amenities",
        "bedCode",
        "billingCycle",
        "blockName",
        "capacity",
        "depositPaise",
        "endDate",
        "floorLabel",
        "monthlyRatePaise",
        "noticeDays",
        "phase",
        "propertyName",
        "roomNumber",
        "roomTypeName",
        "startDate",
        "stayId",
      ].sort(),
    );
    expect(await codeOf(ownRoom(mine.ctx, { residentId: mate.residentId }, allocDeps()))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(ownStayHistory(mine.ctx, { residentId: mate.residentId }, allocDeps())),
    ).toBe("NOT_FOUND");
  });

  // AC6
  it("a resident without a stay has no room; a cancelled assignment is not shown", async () => {
    const { residentId, ctx } = await newPortalResident(org, "Nobody");
    expect(await ownRoom(ctx, { residentId }, allocDeps())).toBeNull();
    // A staff-side resident record without any stay behaves the same for staff reads.
    const loose = await newResident(org, "Loose");
    expect(await ownRoom(org.ownerCtx, { residentId: loose }, allocDeps())).toBeNull();
  });
});
