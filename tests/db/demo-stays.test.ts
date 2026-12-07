import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { ownStay } from "@/server/allocation";
import { seedDemoStays } from "@/server/allocation/demo";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { resolvePortalCtx } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { boardFor } from "@/server/inventory/board";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";
import { resolveCtx } from "@/server/identity/ctx";

/**
 * The demo stays (allocation-and-check-in-06, AC18), against the real database as app_rw: after
 * the seed DEMO-1 has a live hold, two expected arrivals and occupied beds (the board shows
 * every state), the demo resident's portal shows their bed, the seed writes no audit row of its
 * own, and seeding twice changes nothing.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const site: DemoSite = {
  name: `Demo Stays ${run}`,
  slug: `demo-stay-${run}`,
  emailDomain: `demo-stay-${run}.example`,
};

async function seed() {
  const demo = await seedDemo(database, site);
  const resident = demo.accounts.find((a) => a.role === "resident")!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: resident.userId,
    residentEmail: resident.email,
    emailDomain: site.emailDomain,
  });
  const stays = await seedDemoStays(database, { orgId: demo.orgId });
  return { demo, resident, stays };
}

async function snapshot(orgId: string) {
  return withTenant(
    { orgId },
    async (tx) => ({
      stays: (
        await tx.execute(
          sql`select id, resident_id, bed_id, kind, status, period::text, previous_stay_id,
                     updated_at::text
                from stays order by id`,
        )
      ).rows,
      beds: (await tx.execute(sql`select id, condition from beds order by id`)).rows,
      residents: (
        await tx.execute(sql`select id, status, updated_at::text from residents order by id`)
      ).rows,
      audit: (
        await tx.execute(
          sql`select count(*)::int as n from audit_log where action <> 'demo.seeded'`,
        )
      ).rows,
    }),
    database,
  );
}

describe("demo stays seed (AC18)", () => {
  it("gives DEMO-1 a live hold, expected arrivals and occupied beds; the board shows every state", async () => {
    const { demo, stays } = await seed();
    expect(stays.staysCreated).toBe(7);

    const owner = await resolveCtx(
      database,
      {
        sessionId: "s-demo",
        userId: demo.accounts.find((a) => a.role === "owner")!.userId,
        name: "Demo owner",
        email: "owner@demo.example",
        emailVerified: true,
        twoFactorEnabled: true,
        activeMembershipId: null,
      },
      site.slug,
    );
    if (owner.status !== "ok") throw new Error("no demo owner ctx");
    const [property] = await withTenant(
      owner.ctx,
      (tx) => tx.select({ id: schema.properties.id }).from(schema.properties),
      database,
    );
    const board = await boardFor(owner.ctx, { propertyId: property!.id }, { database });
    expect(board.summary.byState).toMatchObject({ occupied: 3, reserved: 3 });
    for (const state of ["vacant", "cleaning", "maintenance", "blocked"] as const) {
      expect(board.summary.byState[state], state).toBeGreaterThan(0);
    }

    const rows = await withTenant(
      owner.ctx,
      async (tx) =>
        (
          await tx.execute<{ kind: string; status: string; checked_in: boolean; n: number }>(
            sql`select kind, status, checked_in_at is not null as checked_in, count(*)::int as n
                  from stays group by 1, 2, 3 order by 1, 2, 3`,
          )
        ).rows,
      database,
    );
    expect(rows).toEqual([
      { kind: "hold", status: "active", checked_in: false, n: 1 },
      { kind: "stay", status: "active", checked_in: false, n: 2 },
      { kind: "stay", status: "active", checked_in: true, n: 3 },
      { kind: "stay", status: "ended", checked_in: true, n: 1 },
    ]);
  });

  it("the demo resident's portal shows their bed", async () => {
    const { resident, demo } = await seed();
    const portal = await resolvePortalCtx(database, {
      sessionId: "s-demo-resident",
      userId: resident.userId,
      name: "Demo resident",
      email: resident.email,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    });
    if (portal.status !== "ok") throw new Error("no portal ctx");
    const [own] = await withTenant(
      { orgId: demo.orgId },
      (tx) =>
        tx
          .select({ id: schema.residents.id })
          .from(schema.residents)
          .where(sql`user_id = ${resident.userId}`),
      database,
    );
    expect(await ownStay(portal.ctx, { residentId: own!.id }, { database })).toMatchObject({
      phase: "checked_in",
      propertyName: "Demo Residency",
      monthlyRatePaise: expect.any(Number),
    });
  });

  it("seeding twice changes nothing, and the stay seed writes no audit row of its own", async () => {
    // everything but the stay seed first, so its own effect on the audit log is isolated
    const demo = await seedDemo(database, {
      ...site,
      slug: `${site.slug}-b`,
      name: `${site.name} B`,
      emailDomain: `b.${site.emailDomain}`,
    });
    const resident = demo.accounts.find((a) => a.role === "resident")!;
    await seedDemoResidents(database, {
      orgId: demo.orgId,
      residentUserId: resident.userId,
      residentEmail: resident.email,
      emailDomain: `b.${site.emailDomain}`,
    });
    const auditBefore = (await snapshot(demo.orgId)).audit;
    expect((await seedDemoStays(database, { orgId: demo.orgId })).staysCreated).toBe(7);
    const after = await snapshot(demo.orgId);
    expect(after.audit).toEqual(auditBefore);
    expect((await seedDemoStays(database, { orgId: demo.orgId })).staysCreated).toBe(0);
    expect(await snapshot(demo.orgId)).toEqual(after);
  });
});
