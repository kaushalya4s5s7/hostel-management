import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignBed, cancelAllocation, holdBed } from "@/server/allocation";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { boardFor } from "@/server/inventory/board";
import { setBedCondition } from "@/server/inventory/conditions";
import { AppError } from "@/server/errors";
import {
  allocDeps,
  auditRows,
  moreBeds,
  newBigOrg,
  newClock,
  newProperty,
  newResident,
  staysOfBed,
  staysOfResident,
  TODAY,
} from "../support/allocation";
import { appDatabaseUrl } from "../support/database";
import {
  codeOf,
  database,
  deps,
  fieldErrorsOf,
  newStaff,
  pool,
  type Org,
} from "../support/inventory";

/**
 * Assign and cancel (allocation-and-check-in-02): AC4 (expected arrival with a rate snapshot,
 * own hold closed, retry returns the first result), AC8 (cancel keeps the record), AC5 (one
 * winner under real parallel transactions on separate connections), and AC3's assign half.
 */

// Ten clients really race: a pool of their own, in this file only.
const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 12 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

const HOUR = 3_600_000;
const terms = {
  startDate: "2026-12-10",
  monthlyRatePaise: 850_000,
  depositPaise: 1_700_000,
  billingCycle: "monthly" as const,
};
const key = () => randomUUID();

async function stateOf(org: Org, propertyId: string, bedId: string, clock = newClock()) {
  const board = await boardFor(org.ownerCtx, { propertyId }, allocDeps(clock));
  return board.blocks
    .flatMap((b) => b.floors.flatMap((f) => f.rooms.flatMap((r) => r.beds)))
    .find((b) => b.id === bedId)?.state;
}

async function residentStatus(org: Org, residentId: string): Promise<string> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (
        await tx.execute<{ status: string }>(
          sql`select status from residents where id = ${residentId}`,
        )
      ).rows[0]!.status,
    database,
  );
}

describe("assignBed (AC4)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  beforeAll(async () => {
    org = await newBigOrg("assign1");
    property = await newProperty(org, "AS-1", 8);
  });

  // AC4
  it("creates an expected arrival: Reserved, resident still a prospect, rate snapshot, audited", async () => {
    const warden = await newStaff(org, "warden", [property.propertyId]);
    const residentId = await newResident(org);
    const bedId = property.bedIds[0]!;
    const result = await assignBed(
      warden.ctx,
      { residentId, bedId, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(result.existing).toBe(false);
    expect(await stateOf(org, property.propertyId, bedId)).toBe("reserved");
    expect(await residentStatus(org, residentId)).toBe("prospect");
    const [row] = await staysOfResident(org, residentId);
    expect(row).toMatchObject({
      kind: "stay",
      status: "active",
      period: "[2026-12-10,)",
      monthly_rate_paise: "850000",
      deposit_paise: "1700000",
      billing_cycle: "monthly",
      checked_in_at: null,
      hold_expires_at: null,
    });
    const audit = await auditRows(org, "stay.assigned", result.stayId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_role: "warden", property_id: property.propertyId });
    expect(audit[0]!.after).toMatchObject({
      residentId,
      bedId,
      startDate: "2026-12-10",
      monthlyRatePaise: 850_000,
      depositPaise: 1_700_000,
      billingCycle: "monthly",
    });
  });

  // AC4
  it("assigning over the resident's own live hold on the bed closes it and remembers it", async () => {
    const residentId = await newResident(org);
    const bedId = property.bedIds[1]!;
    const hold = await holdBed(org.ownerCtx, { residentId, bedId, startDate: TODAY }, allocDeps());
    const result = await assignBed(
      org.ownerCtx,
      { residentId, bedId, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    const rows = await staysOfBed(org, bedId);
    expect(rows.map((r) => [r.kind, r.status])).toEqual([
      ["hold", "ended"],
      ["stay", "active"],
    ]);
    expect(rows[1]).toMatchObject({ id: result.stayId, from_hold_id: hold.stayId });
    expect((await auditRows(org, "stay.assigned", result.stayId))[0]!.after).toMatchObject({
      closedHoldId: hold.stayId,
    });
  });

  // AC4
  it("another resident's live hold → BED_UNAVAILABLE and nothing changes", async () => {
    const bedId = property.bedIds[2]!;
    await holdBed(
      org.ownerCtx,
      { residentId: await newResident(org), bedId, startDate: TODAY },
      allocDeps(),
    );
    const other = await newResident(org);
    expect(
      await codeOf(
        assignBed(
          org.ownerCtx,
          { residentId: other, bedId, ...terms, idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("BED_UNAVAILABLE");
    expect(await staysOfResident(org, other)).toHaveLength(0);
    expect((await staysOfBed(org, bedId)).map((r) => r.status)).toEqual(["active"]);
  });

  // AC4
  it("a retry with the same idempotency key returns the same stay: one row, one audit row", async () => {
    const residentId = await newResident(org);
    const bedId = property.bedIds[3]!;
    const idempotencyKey = key();
    const first = await assignBed(
      org.ownerCtx,
      { residentId, bedId, ...terms, idempotencyKey },
      allocDeps(),
    );
    const again = await assignBed(
      org.ownerCtx,
      { residentId, bedId, ...terms, idempotencyKey },
      allocDeps(),
    );
    expect(again).toEqual({ ...first, existing: true });
    expect(await staysOfResident(org, residentId)).toHaveLength(1);
    expect(await auditRows(org, "stay.assigned", first.stayId)).toHaveLength(1);
  });

  // AC4: validation and a resident that already lives somewhere
  it("validates the terms; a resident with an active stay → RESIDENT_HAS_STAY", async () => {
    const residentId = await newResident(org);
    const bedId = property.bedIds[4]!;
    expect(
      await fieldErrorsOf(
        assignBed(
          org.ownerCtx,
          {
            residentId,
            bedId,
            ...terms,
            monthlyRatePaise: -1,
            depositPaise: 1.5,
            billingCycle: "weekly" as "monthly",
            idempotencyKey: key(),
          },
          allocDeps(),
        ),
      ),
    ).toEqual(expect.arrayContaining(["monthlyRatePaise", "depositPaise", "billingCycle"]));
    expect(
      await fieldErrorsOf(
        assignBed(
          org.ownerCtx,
          { residentId, bedId, ...terms, startDate: "2026-12-06", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toEqual(["startDate"]);
    await assignBed(
      org.ownerCtx,
      { residentId, bedId, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(
      await codeOf(
        assignBed(
          org.ownerCtx,
          { residentId, bedId: property.bedIds[5]!, ...terms, idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("RESIDENT_HAS_STAY");
    expect(await staysOfBed(org, property.bedIds[5]!)).toHaveLength(0);
  });

  // AC4 / AC2: allocation refuses a bed that isn't ready
  it("a bed that isn't ready → BED_NOT_SELLABLE", async () => {
    const bedId = property.bedIds[6]!;
    await setBedCondition(org.ownerCtx, { bedId, condition: "maintenance", reason: "Fan" }, deps);
    expect(
      await codeOf(
        assignBed(
          org.ownerCtx,
          { residentId: await newResident(org), bedId, ...terms, idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("BED_NOT_SELLABLE");
  });
});

describe("expiry against assign (AC3)", () => {
  // AC3
  it("one millisecond before the hold ends an assign gets BED_UNAVAILABLE; at the end it wins and names the hold", async () => {
    const org = await newBigOrg("assign3");
    const property = await newProperty(org, "AS-3", 2);
    const bedId = property.bedIds[0]!;
    const clock = newClock();
    const held = await holdBed(
      org.ownerCtx,
      { residentId: await newResident(org), bedId, startDate: TODAY, hours: 1 },
      allocDeps(clock),
    );
    const buyer = await newResident(org);
    clock.advance(HOUR - 1);
    expect(
      await codeOf(
        assignBed(
          org.ownerCtx,
          { residentId: buyer, bedId, ...terms, idempotencyKey: key() },
          allocDeps(clock),
        ),
      ),
    ).toBe("BED_UNAVAILABLE");
    clock.advance(1);
    const won = await assignBed(
      org.ownerCtx,
      { residentId: buyer, bedId, ...terms, idempotencyKey: key() },
      allocDeps(clock),
    );
    expect((await staysOfBed(org, bedId)).map((r) => r.status)).toEqual(["expired", "active"]);
    expect((await auditRows(org, "stay.assigned", won.stayId))[0]!.after).toMatchObject({
      expiredStayIds: [held.stayId],
    });
  });
});

describe("cancelAllocation (AC8)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  beforeAll(async () => {
    org = await newBigOrg("cancel1");
    property = await newProperty(org, "CA-1", 6);
  });

  // AC8
  it("cancelling a live hold frees the bed, keeps the record with its reason, audits it", async () => {
    const residentId = await newResident(org);
    const bedId = property.bedIds[0]!;
    const hold = await holdBed(org.ownerCtx, { residentId, bedId, startDate: TODAY }, allocDeps());
    expect(await stateOf(org, property.propertyId, bedId)).toBe("reserved");
    await cancelAllocation(
      org.ownerCtx,
      { stayId: hold.stayId, reason: "Changed their mind" },
      allocDeps(),
    );
    expect(await stateOf(org, property.propertyId, bedId)).toBe("vacant");
    const [row] = await staysOfResident(org, residentId);
    expect(row).toMatchObject({ status: "cancelled", cancel_reason: "Changed their mind" });
    const audit = await auditRows(org, "stay.cancelled", hold.stayId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ reason: "Changed their mind", actor_role: "owner" });
    // the bed can be blocked now (TD25 / AC7: after a cancel)
    expect(
      await codeOf(
        setBedCondition(org.ownerCtx, { bedId, condition: "blocked", reason: "Leak" }, deps),
      ),
    ).toBe("ok");
  });

  // AC8
  it("cancelling an expected arrival (a no-show) frees the bed and keeps the record", async () => {
    const residentId = await newResident(org);
    const bedId = property.bedIds[1]!;
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    await cancelAllocation(org.ownerCtx, { stayId, reason: "No-show" }, allocDeps());
    expect(await stateOf(org, property.propertyId, bedId)).toBe("vacant");
    expect((await staysOfResident(org, residentId))[0]).toMatchObject({
      status: "cancelled",
      cancel_reason: "No-show",
    });
    // another resident can have the bed at once
    expect(
      await codeOf(
        assignBed(
          org.ownerCtx,
          { residentId: await newResident(org), bedId, ...terms, idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("ok");
  });

  // AC8
  it("no reason → VALIDATION_FAILED and nothing changes", async () => {
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[2]!, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(
      await fieldErrorsOf(cancelAllocation(org.ownerCtx, { stayId, reason: "  " }, allocDeps())),
    ).toEqual(["reason"]);
    expect((await staysOfResident(org, residentId))[0]!.status).toBe("active");
  });

  // AC8
  it("a checked-in stay → ALREADY_CHECKED_IN; cancelled, expired or ended → INVALID_TRANSITION", async () => {
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[3]!, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    // Check-in is ticket 03; here the row is marked as checked in the way it will be.
    const setRow = (values: ReturnType<typeof sql>) =>
      withTenant(org.ownerCtx, (tx) => tx.execute(values), database);
    await setRow(
      sql`update stays set checked_in_at = now(), billing_start = '2026-12-10' where id = ${stayId}`,
    );
    expect(
      await codeOf(cancelAllocation(org.ownerCtx, { stayId, reason: "Oops" }, allocDeps())),
    ).toBe("ALREADY_CHECKED_IN");
    await setRow(sql`update stays set status = 'ended' where id = ${stayId}`);
    expect(
      await codeOf(cancelAllocation(org.ownerCtx, { stayId, reason: "Oops" }, allocDeps())),
    ).toBe("INVALID_TRANSITION");

    const hold = await holdBed(
      org.ownerCtx,
      { residentId: await newResident(org), bedId: property.bedIds[4]!, startDate: TODAY },
      allocDeps(),
    );
    await cancelAllocation(org.ownerCtx, { stayId: hold.stayId, reason: "Once" }, allocDeps());
    expect(
      await codeOf(
        cancelAllocation(org.ownerCtx, { stayId: hold.stayId, reason: "Twice" }, allocDeps()),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(await auditRows(org, "stay.cancelled", hold.stayId)).toHaveLength(1);

    // a hold past its expiry reads as expired
    const clock = newClock();
    const expiring = await holdBed(
      org.ownerCtx,
      {
        residentId: await newResident(org),
        bedId: property.bedIds[5]!,
        startDate: TODAY,
        hours: 1,
      },
      allocDeps(clock),
    );
    clock.advance(HOUR);
    expect(
      await codeOf(
        cancelAllocation(
          org.ownerCtx,
          { stayId: expiring.stayId, reason: "Late" },
          allocDeps(clock),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
  });

  // AC8: another organisation's stay or one outside the warden's property
  it("a stay of another organisation or of a property outside the scope → NOT_FOUND", async () => {
    const mine = await newProperty(org, "CA-3", 1);
    const { stayId } = await assignBed(
      org.ownerCtx,
      {
        residentId: await newResident(org),
        bedId: mine.bedIds[0]!,
        ...terms,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    const stranger = await newBigOrg("cancel-stranger");
    expect(
      await codeOf(cancelAllocation(stranger.ownerCtx, { stayId, reason: "x" }, allocDeps())),
    ).toBe("NOT_FOUND");
    const other = await newProperty(org, "CA-2", 1);
    const wardenOfOther = await newStaff(org, "warden", [other.propertyId]);
    expect(
      await codeOf(cancelAllocation(wardenOfOther.ctx, { stayId, reason: "x" }, allocDeps())),
    ).toBe("NOT_FOUND");
    expect((await staysOfBed(org, mine.bedIds[0]!))[0]!.status).toBe("active");
  });
});

describe("one winner under concurrency (AC5)", () => {
  const race = () => ({ database: raceDatabase, clock: newClock() });

  async function count(org: Org, where: ReturnType<typeof sql>): Promise<number> {
    return withTenant(
      org.ownerCtx,
      async (tx) =>
        Number(
          (await tx.execute<{ n: string }>(sql`select count(*) as n from stays where ${where}`))
            .rows[0]!.n,
        ),
      database,
    );
  }

  // AC5
  it("ten residents assigned to one bed in parallel: exactly one succeeds, nine get BED_UNAVAILABLE", async () => {
    const org = await newBigOrg("race1");
    const property = await newProperty(org, "RC-1", 2);
    const bedId = property.bedIds[0]!;
    const residents = await Promise.all(Array.from({ length: 10 }, () => newResident(org)));
    const outcomes = await Promise.allSettled(
      residents.map((residentId) =>
        assignBed(org.ownerCtx, { residentId, bedId, ...terms, idempotencyKey: key() }, race()),
      ),
    );
    const codes = outcomes.map((o) =>
      o.status === "fulfilled" ? "ok" : (o.reason as AppError).code,
    );
    expect(codes.filter((c) => c === "ok")).toHaveLength(1);
    expect(codes.filter((c) => c === "BED_UNAVAILABLE")).toHaveLength(9);
    const rows = await staysOfBed(org, bedId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("active");
    expect(await auditRows(org, "stay.assigned")).toHaveLength(1);
  });

  // AC5
  it("one resident assigned to ten beds in parallel: exactly one succeeds, nine get RESIDENT_HAS_STAY", async () => {
    const org = await newBigOrg("race2");
    const property = await newProperty(org, "RC-2", 4);
    const bedIds = [
      ...property.bedIds,
      ...(await moreBeds(org, property)),
      ...(await moreBeds(org, property)),
    ].slice(0, 10);
    expect(bedIds).toHaveLength(10);
    const residentId = await newResident(org);
    const outcomes = await Promise.allSettled(
      bedIds.map((bedId) =>
        assignBed(org.ownerCtx, { residentId, bedId, ...terms, idempotencyKey: key() }, race()),
      ),
    );
    const codes = outcomes.map((o) =>
      o.status === "fulfilled" ? "ok" : (o.reason as AppError).code,
    );
    expect(codes.filter((c) => c === "ok")).toHaveLength(1);
    expect(codes.filter((c) => c === "RESIDENT_HAS_STAY")).toHaveLength(9);
    expect(await staysOfResident(org, residentId)).toHaveLength(1);
    expect(await count(org, sql`true`)).toBe(1);
    expect(await auditRows(org, "stay.assigned")).toHaveLength(1);
  });

  // AC5
  it("a hold and an assignment racing for one bed: one winner, no partial rows", async () => {
    const org = await newBigOrg("race3");
    const property = await newProperty(org, "RC-3", 8);
    for (const bedId of property.bedIds) {
      const [a, b] = [await newResident(org), await newResident(org)];
      const [hold, assign] = await Promise.all([
        codeOf(holdBed(org.ownerCtx, { residentId: a, bedId, startDate: TODAY }, race())),
        codeOf(
          assignBed(
            org.ownerCtx,
            { residentId: b, bedId, ...terms, startDate: TODAY, idempotencyKey: key() },
            race(),
          ),
        ),
      ]);
      expect([hold, assign].filter((c) => c === "ok")).toHaveLength(1);
      expect(hold === "ok" ? assign : hold).toBe("BED_UNAVAILABLE");
      const rows = await staysOfBed(org, bedId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe("active");
    }
    expect(
      (await auditRows(org, "stay.held")).length + (await auditRows(org, "stay.assigned")).length,
    ).toBe(property.bedIds.length);
  });

  // AC4 + AC5: a double submit racing itself
  it("the same idempotency key submitted ten times at once: one stay, everyone gets it", async () => {
    const org = await newBigOrg("race4");
    const property = await newProperty(org, "RC-4", 2);
    const residentId = await newResident(org);
    const idempotencyKey = key();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        assignBed(
          org.ownerCtx,
          { residentId, bedId: property.bedIds[0]!, ...terms, idempotencyKey },
          race(),
        ),
      ),
    );
    expect(new Set(results.map((r) => r.stayId)).size).toBe(1);
    expect(await staysOfResident(org, residentId)).toHaveLength(1);
    expect(await auditRows(org, "stay.assigned")).toHaveLength(1);
  });
});
