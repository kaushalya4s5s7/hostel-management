import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { commandCentre, listDepartures } from "@/server/reports";
import {
  archive,
  newProperty,
  placeHold,
  placeStay,
  reportDeps,
  reportOrg,
} from "../support/reports";
import { database, newStaff, pool, type Org } from "../support/inventory";

/**
 * Departures (dashboard-and-reports-06): AC19 (definition, tile = list), AC20 (roles, scope,
 * export rows).
 */
afterAll(() => pool.end());

async function notice(
  org: Org,
  site: { propertyId: string },
  stayId: string,
  residentId: string,
  exit: string,
  status: "active" | "withdrawn" | "completed" = "active",
) {
  await withTenant(
    org,
    (tx) =>
      tx.execute(sql`
        insert into notices (org_id, property_id, stay_id, resident_id, submitted_at, submitted_by,
                             submitted_role, computed_exit_date, original, status, withdrawn_at,
                             withdrawn_by, withdrawal_reason, completed_at, idempotency_key)
        values (${org.orgId}, ${site.propertyId}, ${stayId}, ${residentId}, now(),
                ${org.ownerCtx.userId}, 'owner', ${exit}::date, '{}'::jsonb, ${status},
                ${status === "withdrawn" ? sql`now()` : null},
                ${status === "withdrawn" ? org.ownerCtx.userId : null},
                ${status === "withdrawn" ? "changed mind" : null},
                ${status === "completed" ? sql`now()` : null}, ${crypto.randomUUID()})`),
    database,
  );
}

describe("departures (AC19, AC20)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("dep");
    p1 = await newProperty(org, "DP-1", 10);
    p2 = await newProperty(org, "DP-2", 4);
    const stay = async (
      property: typeof p1,
      index: number,
      exit: string | null,
      status: "active" | "withdrawn" | "completed" = "active",
      extra: { expected?: boolean } = {},
    ) => {
      const placed = await placeStay(org, {
        propertyId: property.propertyId,
        bedId: property.bedIds[index]!,
        from: "2026-12-01",
        ...extra,
      });
      if (exit) await notice(org, property, placed.stayId, placed.residentId, exit, status);
      return placed;
    };
    // Counted: 10 Jan, 16 Jan, 3 Jan (late) on P1; 12 Jan on P2.
    await stay(p1, 0, "2027-01-10");
    await stay(p1, 1, "2027-01-16");
    await stay(p1, 2, "2027-01-03");
    await stay(p2, 0, "2027-01-12");
    // Not counted: 17 Jan, withdrawn, completed, no notice, not checked in.
    await stay(p1, 3, "2027-01-17");
    await stay(p1, 4, "2027-01-11", "withdrawn");
    await stay(p1, 5, "2027-01-11", "completed");
    await stay(p1, 6, null);
    await stay(p1, 7, "2027-01-11", "active", { expected: true });
    // A hold never departs.
    await placeHold(org, {
      propertyId: p1.propertyId,
      bedId: p1.bedIds[8]!,
      expiresAt: "2027-01-11T00:00:00Z",
    });
  });

  // AC19
  it("counts exits before today + 7 days, late included, and the list has that many rows", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, reportDeps());
    expect(centre.metrics.departures).toEqual({ count: 4, late: 1, windowDays: 7 });
    const list = await listDepartures(org.ownerCtx, {}, reportDeps());
    expect(list.total).toBe(4);
    expect(list.rows.map((r) => [r.exitDate, r.late])).toEqual([
      ["2027-01-03", true],
      ["2027-01-10", false],
      ["2027-01-12", false],
      ["2027-01-16", false],
    ]);
    const one = await listDepartures(org.ownerCtx, { propertyId: p2.propertyId }, reportDeps());
    expect(one.total).toBe(1);
    const centreOne = await commandCentre(
      org.ownerCtx,
      { propertyId: p2.propertyId },
      reportDeps(),
    );
    expect(centreOne.metrics.departures?.count).toBe(1);
  });

  // AC19
  it("counts nothing for an archived property", async () => {
    const other = await reportOrg("dep-arch");
    const site = await newProperty(other, "DA-1", 2);
    const placed = await placeStay(other, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2026-12-01",
    });
    await notice(other, site, placed.stayId, placed.residentId, "2027-01-10");
    expect((await listDepartures(other.ownerCtx, {}, reportDeps())).total).toBe(1);
    await withTenant(
      other,
      (tx) => tx.execute(sql`update stays set status = 'ended' where id = ${placed.stayId}`),
      database,
    );
    await archive(other, site.propertyId);
    expect((await listDepartures(other.ownerCtx, {}, reportDeps())).total).toBe(0);
  });

  // AC20
  it("follows arrivals' roles: a scoped warden sees its property, maintenance none", async () => {
    const warden = (await newStaff(org, "warden", [p1.propertyId])).ctx;
    const maintenance = (await newStaff(org, "maintenance")).ctx;
    const list = await listDepartures(warden, {}, reportDeps());
    expect(list.rows.every((r) => r.propertyId === p1.propertyId)).toBe(true);
    expect(list.total).toBe(3);
    expect((await commandCentre(warden, {}, reportDeps())).metrics.departures?.count).toBe(3);
    expect((await commandCentre(maintenance, {}, reportDeps())).metrics.departures).toBeUndefined();
    await expect(listDepartures(maintenance, {}, reportDeps())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
