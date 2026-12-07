import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignBed, checkIn, holdBed } from "@/server/allocation";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { boardFor } from "@/server/inventory/board";
import { AppError } from "@/server/errors";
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
import { appDatabaseUrl } from "../support/database";
import { codeOf, database, fieldErrorsOf, newStaff, pool, type Org } from "../support/inventory";

/**
 * Check-in (allocation-and-check-in-03): AC9 (rules, keys, billing start, the board and the
 * resident), AC10 (once; a same-key retry; two concurrent check-ins), AC11 (backdating by role,
 * and an overlap on the bed).
 */
const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

const key = () => randomUUID();
const terms = {
  monthlyRatePaise: 850_000,
  depositPaise: 1_700_000,
  billingCycle: "quarterly" as const,
};
const ack = { rulesAck: true, keysIssued: true };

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

describe("checkIn (AC9)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  let next = 0;
  beforeAll(async () => {
    org = await newBigOrg("checkin1");
    property = await newProperty(org, "CI-1", 12);
  });

  /** An expected arrival on a fresh bed. */
  async function arrival(startDate = TODAY) {
    const residentId = await newResident(org);
    const bedId = property.bedIds[next++]!;
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId, startDate, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    return { residentId, bedId, stayId };
  }

  // AC9
  it("checks in an expected arrival today: Occupied, resident active, billing start, audited", async () => {
    const { residentId, bedId, stayId } = await arrival();
    expect(await stateOf(org, property.propertyId, bedId)).toBe("reserved");
    expect(await residentStatus(org, residentId)).toBe("prospect");
    const warden = await newStaff(org, "warden", [property.propertyId]);
    const result = await checkIn(
      warden.ctx,
      { stayId, ...ack, idempotencyKey: key() },
      allocDeps(),
    );
    expect(result).toMatchObject({ stayId, arrivalDate: TODAY, existing: false });
    expect(await stateOf(org, property.propertyId, bedId)).toBe("occupied");
    expect(await residentStatus(org, residentId)).toBe("active");
    const [row] = await staysOfResident(org, residentId);
    expect(row).toMatchObject({
      kind: "stay",
      status: "active",
      period: `[${TODAY},)`,
      billing_start: TODAY,
      monthly_rate_paise: "850000",
      deposit_paise: "1700000",
      billing_cycle: "quarterly",
      keys_issued: true,
      backdated: false,
    });
    expect(row!.checked_in_at).not.toBeNull();
    expect(row!.rules_ack_at).not.toBeNull();
    const audit = await auditRows(org, "stay.checked_in", stayId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_role: "warden", property_id: property.propertyId });
    expect(audit[0]!.after).toMatchObject({
      arrivalDate: TODAY,
      keysIssued: true,
      backdated: false,
    });
  });

  // AC9
  it("keys not issued is recorded as no", async () => {
    const { stayId, residentId } = await arrival();
    await checkIn(
      org.ownerCtx,
      { stayId, rulesAck: true, keysIssued: false, idempotencyKey: key() },
      allocDeps(),
    );
    expect((await staysOfResident(org, residentId))[0]!.keys_issued).toBe(false);
  });

  // AC9
  it("rulesAck false or missing → VALIDATION_FAILED; a future arrival date → VALIDATION_FAILED; nothing changes", async () => {
    const { stayId, residentId } = await arrival();
    expect(
      await fieldErrorsOf(
        checkIn(
          org.ownerCtx,
          { stayId, rulesAck: false, keysIssued: true, idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toEqual(["rulesAck"]);
    expect(
      await fieldErrorsOf(
        checkIn(
          org.ownerCtx,
          { stayId, keysIssued: true, idempotencyKey: key() } as never,
          allocDeps(),
        ),
      ),
    ).toEqual(["rulesAck"]);
    expect(
      await fieldErrorsOf(
        checkIn(
          org.ownerCtx,
          { stayId, ...ack, arrivalDate: "2026-12-08", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toEqual(["arrivalDate"]);
    const [row] = await staysOfResident(org, residentId);
    expect(row!.checked_in_at).toBeNull();
    expect(await residentStatus(org, residentId)).toBe("prospect");
    expect(await auditRows(org, "stay.checked_in", stayId)).toHaveLength(0);
  });

  // AC9
  it("checking in a hold → INVALID_TRANSITION; a cancelled arrival too", async () => {
    const hold = await holdBed(
      org.ownerCtx,
      { residentId: await newResident(org), bedId: property.bedIds[next++]!, startDate: TODAY },
      allocDeps(),
    );
    expect(
      await codeOf(
        checkIn(org.ownerCtx, { stayId: hold.stayId, ...ack, idempotencyKey: key() }, allocDeps()),
      ),
    ).toBe("INVALID_TRANSITION");
    const { stayId } = await arrival();
    await withTenant(
      org.ownerCtx,
      (tx) => tx.execute(sql`update stays set status = 'cancelled' where id = ${stayId}`),
      database,
    );
    expect(
      await codeOf(checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey: key() }, allocDeps())),
    ).toBe("INVALID_TRANSITION");
  });

  // AC9: a late arrival starts on the day they arrive
  it("an arrival after the assigned start date starts the stay on the arrival date", async () => {
    const { stayId, residentId } = await arrival("2026-12-07");
    const clock = newClock("2026-12-09T10:00:00Z");
    await checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey: key() }, allocDeps(clock));
    expect((await staysOfResident(org, residentId))[0]).toMatchObject({
      period: "[2026-12-09,)",
      billing_start: "2026-12-09",
    });
  });
});

describe("check in once (AC10)", () => {
  // AC10
  it("a second check-in → ALREADY_CHECKED_IN; a same-key retry returns the first result", async () => {
    const org = await newBigOrg("checkin2");
    const property = await newProperty(org, "CI-2", 2);
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[0]!, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    const idempotencyKey = key();
    const first = await checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey }, allocDeps());
    const retry = await checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey }, allocDeps());
    expect(retry).toEqual({ ...first, existing: true });
    expect(
      await codeOf(checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey: key() }, allocDeps())),
    ).toBe("ALREADY_CHECKED_IN");
    expect(await auditRows(org, "stay.checked_in", stayId)).toHaveLength(1);
    expect((await staysOfResident(org, residentId))[0]!.billing_start).toBe(TODAY);
  });

  // AC10
  it("two concurrent check-ins: exactly one succeeds, one audit row, billing start unchanged", async () => {
    const org = await newBigOrg("checkin3");
    const property = await newProperty(org, "CI-3", 5);
    for (const bedId of property.bedIds) {
      const residentId = await newResident(org);
      const { stayId } = await assignBed(
        org.ownerCtx,
        { residentId, bedId, startDate: TODAY, ...terms, idempotencyKey: key() },
        allocDeps(),
      );
      const race = () => ({ database: raceDatabase, clock: newClock() });
      const outcomes = await Promise.allSettled([
        checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey: key() }, race()),
        checkIn(org.ownerCtx, { stayId, ...ack, idempotencyKey: key() }, race()),
      ]);
      const codes = outcomes.map((o) =>
        o.status === "fulfilled" ? "ok" : (o.reason as AppError).code,
      );
      expect(codes.sort()).toEqual(["ALREADY_CHECKED_IN", "ok"]);
      expect(await auditRows(org, "stay.checked_in", stayId)).toHaveLength(1);
      expect((await staysOfResident(org, residentId))[0]!.billing_start).toBe(TODAY);
    }
  });

  // AC10: the same key twice at once is one check-in
  it("the same key submitted at once is one check-in", async () => {
    const org = await newBigOrg("checkin4");
    const property = await newProperty(org, "CI-4", 2);
    const { stayId } = await assignBed(
      org.ownerCtx,
      {
        residentId: await newResident(org),
        bedId: property.bedIds[0]!,
        startDate: TODAY,
        ...terms,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    const idempotencyKey = key();
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        checkIn(
          org.ownerCtx,
          { stayId, ...ack, idempotencyKey },
          { database: raceDatabase, clock: newClock() },
        ),
      ),
    );
    expect(results.filter((r) => !r.existing)).toHaveLength(1);
    expect(await auditRows(org, "stay.checked_in", stayId)).toHaveLength(1);
  });
});

describe("backdating (AC11)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  beforeAll(async () => {
    org = await newBigOrg("checkin5");
    property = await newProperty(org, "CI-5", 6);
  });

  // AC11
  it("a warden with an earlier arrival date → BACKDATE_NOT_ALLOWED and nothing changes", async () => {
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: property.bedIds[0]!, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    const warden = await newStaff(org, "warden", [property.propertyId]);
    expect(
      await codeOf(
        checkIn(
          warden.ctx,
          { stayId, ...ack, arrivalDate: "2026-12-05", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("BACKDATE_NOT_ALLOWED");
    expect((await staysOfResident(org, residentId))[0]!.checked_in_at).toBeNull();
    expect(await auditRows(org, "stay.checked_in", stayId)).toHaveLength(0);
  });

  // AC11
  it.each(["owner", "admin"] as const)(
    "an %s may backdate: the stay starts on that date and the audit row marks it",
    async (role) => {
      const residentId = await newResident(org);
      const { stayId } = await assignBed(
        org.ownerCtx,
        {
          residentId,
          bedId: property.bedIds[role === "owner" ? 1 : 2]!,
          startDate: TODAY,
          ...terms,
          idempotencyKey: key(),
        },
        allocDeps(),
      );
      const ctx = role === "owner" ? org.ownerCtx : (await newStaff(org, "admin")).ctx;
      await checkIn(
        ctx,
        { stayId, ...ack, arrivalDate: "2026-12-03", idempotencyKey: key() },
        allocDeps(),
      );
      expect((await staysOfResident(org, residentId))[0]).toMatchObject({
        period: "[2026-12-03,)",
        billing_start: "2026-12-03",
        backdated: true,
      });
      expect((await auditRows(org, "stay.checked_in", stayId))[0]!.after).toMatchObject({
        arrivalDate: "2026-12-03",
        backdated: true,
      });
    },
  );

  // AC11
  it("an arrival that would overlap another stay on the bed → BED_UNAVAILABLE", async () => {
    // An earlier stay on the bed that ended on 10 Dec, and a new arrival whose start is 10 Dec:
    // checking in on 5 Dec would overlap the earlier stay.
    const bedId = property.bedIds[3]!;
    const earlier = await newResident(org);
    await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute(sql`
          insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period,
                             monthly_rate_paise, deposit_paise, billing_cycle, checked_in_at,
                             billing_start)
          values (${org.orgId}, ${property.propertyId}, ${earlier}, ${bedId}, 'stay', 'active',
                  '[2026-11-01,2026-12-10)', 1, 1, 'monthly', now(), '2026-11-01')`),
      database,
    );
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId, startDate: "2026-12-10", ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(
      await codeOf(
        checkIn(
          org.ownerCtx,
          { stayId, ...ack, arrivalDate: "2026-12-05", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("BED_UNAVAILABLE");
    const rows = await staysOfBed(org, bedId);
    expect(rows.find((r) => r.id === stayId)).toMatchObject({
      checked_in_at: null,
      period: "[2026-12-10,)",
    });
    expect(await residentStatus(org, residentId)).toBe("prospect");
    expect(await auditRows(org, "stay.checked_in", stayId)).toHaveLength(0);
  });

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
});
