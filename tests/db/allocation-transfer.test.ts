import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignBed, checkIn, holdBed, transferResident } from "@/server/allocation";
import { submitNotice } from "@/server/settlement";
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
 * Transfer (allocation-and-check-in-04): AC12 (the old stay ends on the effective date with its
 * start and rate untouched, the new one starts there, the old bed is Cleaning) and AC13 (a
 * target that is taken, or lost to a racing assignment, leaves the old stay, the old bed and
 * the audit log as they were; a held target is consumed; a retry returns the first result).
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
const MOVED_IN = "2026-11-20";

async function bedState(org: Org, propertyId: string, bedId: string) {
  const board = await boardFor(org.ownerCtx, { propertyId }, allocDeps());
  return board.blocks
    .flatMap((b) => b.floors.flatMap((f) => f.rooms.flatMap((r) => r.beds)))
    .find((b) => b.id === bedId)?.state;
}

async function bedCondition(org: Org, bedId: string): Promise<string> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (await tx.execute<{ condition: string }>(sql`select condition from beds where id = ${bedId}`))
        .rows[0]!.condition,
    database,
  );
}

async function preferredProperty(org: Org, residentId: string): Promise<string | null> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (
        await tx.execute<{ p: string | null }>(
          sql`select preferred_property_id as p from residents where id = ${residentId}`,
        )
      ).rows[0]!.p,
    database,
  );
}

describe("transferResident (AC12)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;
  let used = 0;
  let used2 = 0;

  beforeAll(async () => {
    org = await newBigOrg("transfer1");
    p1 = await newProperty(org, "TR-1", 20);
    p1.bedIds.push(...(await moreBeds(org, p1)));
    p2 = await newProperty(org, "TR-2", 4);
  });

  /** A resident checked in (by the owner, backdated) on the next free bed of property 1. */
  async function checkedIn(arrival = MOVED_IN) {
    const residentId = await newResident(org);
    const bedId = p1.bedIds[used++]!;
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    await checkIn(
      org.ownerCtx,
      { stayId, rulesAck: true, keysIssued: true, arrivalDate: arrival, idempotencyKey: key() },
      allocDeps(),
    );
    return { residentId, bedId, stayId };
  }

  // AC12
  it("ends the old stay on the effective date, starts a checked-in stay on the new bed with the new rate, audited", async () => {
    const { residentId, bedId, stayId } = await checkedIn();
    const target = p1.bedIds[used++]!;
    const warden = await newStaff(org, "warden", [p1.propertyId]);
    const result = await transferResident(
      warden.ctx,
      {
        stayId,
        toBedId: target,
        reason: "Wants a quieter room",
        newRatePaise: 900_000,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    expect(result).toMatchObject({ previousStayId: stayId, toBedId: target, effectiveDate: TODAY });

    const [oldRow, newRow] = await staysOfResident(org, residentId);
    // the old stay: start, rate, billing start untouched; ended where the new one begins
    expect(oldRow).toMatchObject({
      id: stayId,
      status: "ended",
      period: `[${MOVED_IN},${TODAY})`,
      monthly_rate_paise: "850000",
      billing_start: MOVED_IN,
      bed_id: bedId,
    });
    expect(newRow).toMatchObject({
      id: result.stayId,
      status: "active",
      kind: "stay",
      bed_id: target,
      period: `[${TODAY},)`,
      monthly_rate_paise: "900000",
      deposit_paise: "1700000",
      billing_cycle: "quarterly",
      billing_start: TODAY,
      previous_stay_id: stayId,
      transfer_reason: "Wants a quieter room",
    });
    expect(newRow!.checked_in_at).not.toBeNull();
    expect(await bedState(org, p1.propertyId, bedId)).toBe("cleaning");
    expect(await bedState(org, p1.propertyId, target)).toBe("occupied");

    const audit = await auditRows(org, "stay.transferred", result.stayId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_role: "warden",
      reason: "Wants a quieter room",
      property_id: p1.propertyId,
    });
    expect(audit[0]!.before).toMatchObject({ stayId, bedId, monthlyRatePaise: 850_000 });
    expect(audit[0]!.after).toMatchObject({
      bedId: target,
      monthlyRatePaise: 900_000,
      effectiveDate: TODAY,
    });
  });

  // AC12
  it("keeps the old rate when no new one is given", async () => {
    const { residentId, stayId } = await checkedIn();
    await transferResident(
      org.ownerCtx,
      { stayId, toBedId: p1.bedIds[used++]!, reason: "Swap", idempotencyKey: key() },
      allocDeps(),
    );
    expect((await staysOfResident(org, residentId))[1]!.monthly_rate_paise).toBe("850000");
  });

  // AC12
  it("an owner may backdate; the periods are adjacent with no gap or overlap", async () => {
    const { residentId, stayId } = await checkedIn();
    await transferResident(
      org.ownerCtx,
      {
        stayId,
        toBedId: p1.bedIds[used++]!,
        effectiveDate: "2026-12-01",
        reason: "Moved earlier in the month",
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    const [oldRow, newRow] = await staysOfResident(org, residentId);
    expect(oldRow!.period).toBe(`[${MOVED_IN},2026-12-01)`);
    expect(newRow!.period).toBe("[2026-12-01,)");
    expect(newRow!.backdated).toBe(true);
  });

  // AC12
  it("a transfer to another property moves the resident's scope with them", async () => {
    const { residentId, stayId } = await checkedIn();
    const target = p2.bedIds[used2++]!;
    expect(await preferredProperty(org, residentId)).toBe(p1.propertyId);
    const result = await transferResident(
      org.ownerCtx,
      { stayId, toBedId: target, reason: "New branch", idempotencyKey: key() },
      allocDeps(),
    );
    expect(await preferredProperty(org, residentId)).toBe(p2.propertyId);
    expect(await bedState(org, p2.propertyId, target)).toBe("occupied");
    expect((await auditRows(org, "stay.transferred", result.stayId))[0]!.property_id).toBe(
      p2.propertyId,
    );
  });

  // AC12
  it("refuses bad input and changes nothing", async () => {
    const { residentId, bedId, stayId } = await checkedIn();
    const target = p1.bedIds[used++]!;
    const before = await staysOfResident(org, residentId);
    const call = (extra: Record<string, unknown>, ctx = org.ownerCtx) =>
      transferResident(
        ctx,
        { stayId, toBedId: target, reason: "Because", idempotencyKey: key(), ...extra },
        allocDeps(),
      );
    expect(await fieldErrorsOf(call({ reason: "  " }))).toEqual(["reason"]);
    expect(await fieldErrorsOf(call({ toBedId: bedId }))).toEqual(["toBedId"]);
    expect(await codeOf(call({ effectiveDate: MOVED_IN }))).toBe("EFFECTIVE_DATE_INVALID");
    expect(await codeOf(call({ effectiveDate: "2026-11-01" }))).toBe("EFFECTIVE_DATE_INVALID");
    expect(await codeOf(call({ effectiveDate: "2026-12-08" }))).toBe("EFFECTIVE_DATE_INVALID");
    const warden = await newStaff(org, "warden", [p1.propertyId]);
    expect(await codeOf(call({ effectiveDate: "2026-12-03" }, warden.ctx))).toBe(
      "BACKDATE_NOT_ALLOWED",
    );
    const blocked = p1.bedIds[used++]!;
    await setBedCondition(
      org.ownerCtx,
      { bedId: blocked, condition: "blocked", reason: "x" },
      deps,
    );
    expect(await codeOf(call({ toBedId: blocked }))).toBe("BED_NOT_SELLABLE");
    expect(await staysOfResident(org, residentId)).toEqual(before);
    expect(await bedCondition(org, bedId)).toBe("ready");
    expect(await auditRows(org, "stay.transferred")).not.toContainEqual(
      expect.objectContaining({ reason: "Because" }),
    );
  });

  // AC12
  it("an expected arrival or an ended stay → INVALID_TRANSITION", async () => {
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: p1.bedIds[used++]!, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(
      await codeOf(
        transferResident(
          org.ownerCtx,
          { stayId, toBedId: p1.bedIds[used++]!, reason: "x", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("INVALID_TRANSITION");

    const moved = await checkedIn();
    await transferResident(
      org.ownerCtx,
      { stayId: moved.stayId, toBedId: p1.bedIds[used++]!, reason: "x", idempotencyKey: key() },
      allocDeps(),
    );
    expect(
      await codeOf(
        transferResident(
          org.ownerCtx,
          {
            stayId: moved.stayId,
            toBedId: p1.bedIds[used++]!,
            reason: "again",
            idempotencyKey: key(),
          },
          allocDeps(),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
  });
});

describe("transfer atomicity (AC13)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  let used = 0;

  beforeAll(async () => {
    org = await newBigOrg("transfer2");
    property = await newProperty(org, "TR-3", 20);
  });

  async function checkedIn() {
    const residentId = await newResident(org);
    const bedId = property.bedIds[used++]!;
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    await checkIn(
      org.ownerCtx,
      { stayId, rulesAck: true, keysIssued: false, arrivalDate: MOVED_IN, idempotencyKey: key() },
      allocDeps(),
    );
    return { residentId, bedId, stayId };
  }

  // AC13
  it("a taken target → BED_UNAVAILABLE and the old stay, old bed and audit log are unchanged", async () => {
    const { residentId, bedId, stayId } = await checkedIn();
    const target = property.bedIds[used++]!;
    await assignBed(
      org.ownerCtx,
      {
        residentId: await newResident(org),
        bedId: target,
        startDate: TODAY,
        ...terms,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    const before = await staysOfResident(org, residentId);
    const auditBefore = await auditRows(org, "stay.transferred");
    expect(
      await codeOf(
        transferResident(
          org.ownerCtx,
          { stayId, toBedId: target, reason: "Try", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("BED_UNAVAILABLE");
    expect(await staysOfResident(org, residentId)).toEqual(before);
    expect(await bedCondition(org, bedId)).toBe("ready");
    expect(await auditRows(org, "stay.transferred")).toEqual(auditBefore);
  });

  // AC13
  it("a transfer racing an assignment for the same target: one winner, and a lost transfer leaves nothing behind", async () => {
    for (let round = 0; round < 4; round++) {
      const { residentId, bedId, stayId } = await checkedIn();
      const target = property.bedIds[used++]!;
      const rival = await newResident(org);
      const race = () => ({ database: raceDatabase, clock: newClock() });
      const before = await staysOfResident(org, residentId);
      const outcomes = await Promise.allSettled([
        transferResident(
          org.ownerCtx,
          { stayId, toBedId: target, reason: `Race ${round}`, idempotencyKey: key() },
          race(),
        ),
        assignBed(
          org.ownerCtx,
          { residentId: rival, bedId: target, startDate: TODAY, ...terms, idempotencyKey: key() },
          race(),
        ),
      ]);
      const codes = outcomes.map((o) =>
        o.status === "fulfilled" ? "ok" : (o.reason as AppError).code,
      );
      expect(codes.filter((c) => c === "ok")).toHaveLength(1);
      expect(codes.filter((c) => c === "BED_UNAVAILABLE")).toHaveLength(1);
      const targetRows = await staysOfBed(org, target);
      expect(targetRows.filter((r) => r.status === "active")).toHaveLength(1);
      if (codes[0] !== "ok") {
        // the transfer lost: the old stay, old bed and the audit are as before
        expect(await staysOfResident(org, residentId)).toEqual(before);
        expect(await bedCondition(org, bedId)).toBe("ready");
        expect(
          (await auditRows(org, "stay.transferred")).filter((a) => a.reason === `Race ${round}`),
        ).toHaveLength(0);
      } else {
        expect((await staysOfResident(org, residentId))[0]!.status).toBe("ended");
        expect(
          (await auditRows(org, "stay.transferred")).filter((a) => a.reason === `Race ${round}`),
        ).toHaveLength(1);
      }
    }
  });

  // AC13
  it("a target held for the same resident succeeds and closes that hold; another resident's hold refuses", async () => {
    const { residentId, stayId } = await checkedIn();
    const target = property.bedIds[used++]!;
    const hold = await holdBed(
      org.ownerCtx,
      { residentId, bedId: target, startDate: TODAY },
      allocDeps(),
    );
    const result = await transferResident(
      org.ownerCtx,
      { stayId, toBedId: target, reason: "Moving into the held bed", idempotencyKey: key() },
      allocDeps(),
    );
    const rows = await staysOfBed(org, target);
    expect(rows.map((r) => [r.kind, r.status])).toEqual([
      ["hold", "ended"],
      ["stay", "active"],
    ]);
    expect(rows[1]).toMatchObject({ id: result.stayId, from_hold_id: hold.stayId });

    const mover = await checkedIn();
    const heldByOther = property.bedIds[used++]!;
    await holdBed(
      org.ownerCtx,
      { residentId: await newResident(org), bedId: heldByOther, startDate: TODAY },
      allocDeps(),
    );
    expect(
      await codeOf(
        transferResident(
          org.ownerCtx,
          { stayId: mover.stayId, toBedId: heldByOther, reason: "No", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("BED_UNAVAILABLE");
  });

  // AC13
  it("a retry with the same idempotency key returns the first result: one new stay, one audit row", async () => {
    const { residentId, stayId } = await checkedIn();
    const target = property.bedIds[used++]!;
    const idempotencyKey = key();
    const first = await transferResident(
      org.ownerCtx,
      { stayId, toBedId: target, reason: "Once", idempotencyKey },
      allocDeps(),
    );
    const again = await transferResident(
      org.ownerCtx,
      { stayId, toBedId: target, reason: "Once", idempotencyKey },
      allocDeps(),
    );
    expect(again).toEqual({ ...first, existing: true });
    expect(await staysOfResident(org, residentId)).toHaveLength(2);
    expect(await auditRows(org, "stay.transferred", first.stayId)).toHaveLength(1);
  });

  // AC13: two transfers into each other's beds can't deadlock
  it("two residents swapping beds at once end with a consistent state (no deadlock)", async () => {
    const a = await checkedIn();
    const b = await checkedIn();
    const race = () => ({ database: raceDatabase, clock: newClock() });
    const outcomes = await Promise.allSettled([
      transferResident(
        org.ownerCtx,
        { stayId: a.stayId, toBedId: b.bedId, reason: "Swap", idempotencyKey: key() },
        race(),
      ),
      transferResident(
        org.ownerCtx,
        { stayId: b.stayId, toBedId: a.bedId, reason: "Swap", idempotencyKey: key() },
        race(),
      ),
    ]);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        expect((outcome.reason as AppError).code).toBe("BED_UNAVAILABLE");
      }
    }
    for (const bedId of [a.bedId, b.bedId]) {
      const active = (await staysOfBed(org, bedId)).filter((r) => r.status === "active");
      expect(active.length).toBeLessThanOrEqual(1);
    }
  });

  // checkout-and-settlement AC4 (D16): a notice belongs to one stay, so the transfer waits
  it("refuses a resident who has given notice, and changes nothing", async () => {
    const a = await checkedIn();
    const target = property.bedIds[used++]!;
    await submitNotice(
      org.ownerCtx,
      { stayId: a.stayId, reason: "Told me at the desk", idempotencyKey: key() },
      allocDeps(),
    );
    expect(
      await codeOf(
        transferResident(
          org.ownerCtx,
          { stayId: a.stayId, toBedId: target, reason: "Move", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    const rows = await staysOfResident(org, a.residentId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("active");
    expect((await staysOfBed(org, target)).filter((r) => r.status === "active")).toEqual([]);
  });
});
