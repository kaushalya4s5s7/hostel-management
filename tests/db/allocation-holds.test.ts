import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holdBed } from "@/server/allocation";
import { boardFor } from "@/server/inventory/board";
import { setBedCondition } from "@/server/inventory/conditions";
import { archiveProperty } from "@/server/inventory/properties";
import { archiveBed } from "@/server/inventory/rooms";
import {
  allocDeps,
  auditRows,
  newBigOrg,
  newClock,
  newProperty,
  newResident,
  staysOfBed,
  staysOfResident,
  TODAY,
} from "../support/allocation";
import {
  codeOf,
  deps,
  fieldErrorsOf,
  newStaff,
  pool,
  roomDeps,
  type Org,
} from "../support/inventory";

/**
 * Holds (allocation-and-check-in-01): AC1 (hold, same-hold return, one live hold per resident,
 * past start date), AC2 (a bed that can't be allocated), AC3 (lazy expiry at the boundary with
 * the fake clock; no scheduler runs).
 */
afterAll(() => pool.end());

const HOUR = 3_600_000;

async function stateOf(org: Org, propertyId: string, bedId: string, clock = newClock()) {
  const board = await boardFor(org.ownerCtx, { propertyId }, allocDeps(clock));
  return board.blocks
    .flatMap((b) => b.floors.flatMap((f) => f.rooms.flatMap((r) => r.beds)))
    .find((b) => b.id === bedId)?.state;
}

describe("holdBed (AC1)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  beforeAll(async () => {
    org = await newBigOrg("hold1");
    property = await newProperty(org, "HD-1", 6);
  });

  // AC1
  it("a warden in scope holds a ready bed: Reserved, expires after hold_hours, audited", async () => {
    const warden = await newStaff(org, "warden", [property.propertyId]);
    const residentId = await newResident(org);
    const clock = newClock();
    const bedId = property.bedIds[0]!;
    const result = await holdBed(
      warden.ctx,
      { residentId, bedId, startDate: TODAY },
      allocDeps(clock),
    );
    expect(result.existing).toBe(false);
    expect(result.holdExpiresAt).toBe(new Date(clock.now().getTime() + 48 * HOUR).toISOString());
    expect(await stateOf(org, property.propertyId, bedId, clock)).toBe("reserved");

    const rows = await staysOfResident(org, residentId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "hold", status: "active", bed_id: bedId });
    expect(rows[0]!.period).toBe(`[${TODAY},)`);

    const audit = await auditRows(org, "stay.held", result.stayId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_role: "warden",
      property_id: property.propertyId,
    });
    expect(audit[0]!.after).toMatchObject({ residentId, bedId, hours: 48 });
  });

  // AC1
  it("the given hours replace the policy", async () => {
    const residentId = await newResident(org);
    const clock = newClock();
    const result = await holdBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[1]!, startDate: TODAY, hours: 5 },
      allocDeps(clock),
    );
    expect(result.holdExpiresAt).toBe(new Date(clock.now().getTime() + 5 * HOUR).toISOString());
  });

  // AC1
  it("holding the same bed for the same resident again returns the same hold, with no new row or audit", async () => {
    const residentId = await newResident(org);
    const bedId = property.bedIds[2]!;
    const first = await holdBed(org.ownerCtx, { residentId, bedId, startDate: TODAY }, allocDeps());
    const again = await holdBed(org.ownerCtx, { residentId, bedId, startDate: TODAY }, allocDeps());
    expect(again).toMatchObject({ stayId: first.stayId, existing: true });
    expect(await staysOfResident(org, residentId)).toHaveLength(1);
    expect(await auditRows(org, "stay.held", first.stayId)).toHaveLength(1);
  });

  // AC1
  it("a second live hold for the resident on another bed → RESIDENT_HAS_HOLD; another resident's hold on a held bed → BED_UNAVAILABLE", async () => {
    const residentId = await newResident(org);
    await holdBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[3]!, startDate: TODAY },
      allocDeps(),
    );
    expect(
      await codeOf(
        holdBed(
          org.ownerCtx,
          { residentId, bedId: property.bedIds[4]!, startDate: TODAY },
          allocDeps(),
        ),
      ),
    ).toBe("RESIDENT_HAS_HOLD");
    expect(await staysOfBed(org, property.bedIds[4]!)).toHaveLength(0);
    expect(
      await codeOf(
        holdBed(
          org.ownerCtx,
          { residentId: await newResident(org), bedId: property.bedIds[3]!, startDate: TODAY },
          allocDeps(),
        ),
      ),
    ).toBe("BED_UNAVAILABLE");
  });

  // AC1
  it("a start date before today → VALIDATION_FAILED, nothing written", async () => {
    const residentId = await newResident(org);
    expect(
      await fieldErrorsOf(
        holdBed(
          org.ownerCtx,
          { residentId, bedId: property.bedIds[5]!, startDate: "2026-12-06" },
          allocDeps(),
        ),
      ),
    ).toEqual(["startDate"]);
    expect(await staysOfResident(org, residentId)).toHaveLength(0);
  });

  // AC1: the date is the property's calendar date, not UTC's
  it("'today' is the property's date: 7 Dec in Kolkata at 20:00 UTC on 6 Dec", async () => {
    const residentId = await newResident(org);
    const clock = newClock("2026-12-06T20:00:00Z"); // 01:30 on 7 Dec in Asia/Kolkata
    const result = await holdBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[5]!, startDate: "2026-12-07", hours: 1 },
      allocDeps(clock),
    );
    expect(result.existing).toBe(false);
  });
});

describe("a bed that can't be allocated (AC2)", () => {
  // AC2
  it("blocked, maintenance, cleaning, archived beds and an archived property → BED_NOT_SELLABLE, nothing written", async () => {
    const org = await newBigOrg("hold2");
    const property = await newProperty(org, "HD-2", 6);
    const [blocked, maintenance, cleaning, archived, ok] = property.bedIds as [
      string,
      string,
      string,
      string,
      string,
    ];
    for (const [bedId, condition] of [
      [blocked, "blocked"],
      [maintenance, "maintenance"],
      [cleaning, "cleaning"],
    ] as const) {
      await setBedCondition(org.ownerCtx, { bedId, condition, reason: "Test" }, deps);
    }
    await archiveBed(org.ownerCtx, { bedId: archived, reason: "Test" }, roomDeps);
    const residentId = await newResident(org);
    for (const bedId of [blocked, maintenance, cleaning, archived]) {
      expect(
        await codeOf(holdBed(org.ownerCtx, { residentId, bedId, startDate: TODAY }, allocDeps())),
      ).toBe("BED_NOT_SELLABLE");
    }
    expect(await staysOfResident(org, residentId)).toHaveLength(0);
    expect(await auditRows(org, "stay.held")).toHaveLength(0);

    const closing = await newProperty(org, "HD-3", 2);
    await archiveProperty(org.ownerCtx, { propertyId: closing.propertyId, reason: "Closed" }, deps);
    expect(
      await codeOf(
        holdBed(
          org.ownerCtx,
          { residentId, bedId: closing.bedIds[0]!, startDate: TODAY },
          allocDeps(),
        ),
      ),
    ).toBe("BED_NOT_SELLABLE");
    expect(await staysOfResident(org, residentId)).toHaveLength(0);

    // the ready bed still works
    expect(
      await codeOf(holdBed(org.ownerCtx, { residentId, bedId: ok, startDate: TODAY }, allocDeps())),
    ).toBe("ok");
  });
});

describe("hold expiry (AC3)", () => {
  // AC3
  it("one millisecond before hold_expires_at the bed is Reserved; at it the bed is Vacant and a new hold wins, naming the old one", async () => {
    const org = await newBigOrg("hold3");
    const property = await newProperty(org, "HD-4", 2);
    const bedId = property.bedIds[0]!;
    const clock = newClock();
    const first = await newResident(org);
    const second = await newResident(org);
    const held = await holdBed(
      org.ownerCtx,
      { residentId: first, bedId, startDate: TODAY, hours: 1 },
      allocDeps(clock),
    );

    clock.advance(HOUR - 1);
    expect(await stateOf(org, property.propertyId, bedId, clock)).toBe("reserved");
    expect(
      await codeOf(
        holdBed(org.ownerCtx, { residentId: second, bedId, startDate: TODAY }, allocDeps(clock)),
      ),
    ).toBe("BED_UNAVAILABLE");
    // the refused attempt left nothing behind: the first hold is still active
    expect((await staysOfBed(org, bedId)).map((r) => r.status)).toEqual(["active"]);

    clock.advance(1);
    expect(await stateOf(org, property.propertyId, bedId, clock)).toBe("vacant");
    // not yet marked: no scheduler ran, only readers treat it as vacant
    expect((await staysOfBed(org, bedId))[0]!.status).toBe("active");

    const winner = await holdBed(
      org.ownerCtx,
      { residentId: second, bedId, startDate: TODAY },
      allocDeps(clock),
    );
    expect((await staysOfBed(org, bedId)).map((r) => r.status)).toEqual(["expired", "active"]);
    const audit = await auditRows(org, "stay.held", winner.stayId);
    expect(audit[0]!.after).toMatchObject({ expiredStayIds: [held.stayId] });
    expect(await stateOf(org, property.propertyId, bedId, clock)).toBe("reserved");
  });

  // AC3
  it("an expired hold doesn't stop its own resident holding another bed", async () => {
    const org = await newBigOrg("hold3b");
    const property = await newProperty(org, "HD-5", 2);
    const clock = newClock();
    const residentId = await newResident(org);
    await holdBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[0]!, startDate: TODAY, hours: 1 },
      allocDeps(clock),
    );
    clock.advance(HOUR);
    expect(
      await codeOf(
        holdBed(
          org.ownerCtx,
          { residentId, bedId: property.bedIds[1]!, startDate: TODAY },
          allocDeps(clock),
        ),
      ),
    ).toBe("ok");
  });
});
