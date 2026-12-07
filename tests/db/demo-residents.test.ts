import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { resolvePortalCtx } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoResidents } from "@/server/residents/demo";
import { getOwnResident } from "@/server/residents/onboarding";
import { appDatabaseUrl } from "../support/database";

/**
 * The demo property, beds and residents (residents-05, AC11), against the real database as
 * app_rw: after the seed the demo organisation has the property, 30 beds in mixed conditions
 * and 8 residents in mixed states; seeding twice changes nothing; the demo resident account
 * sees its own profile.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const site: DemoSite = {
  name: `Demo Residents ${run}`,
  slug: `demo-res-${run}`,
  emailDomain: `demo-res-${run}.example`,
};

async function seed() {
  const demo = await seedDemo(database, site);
  const resident = demo.accounts.find((a) => a.role === "resident")!;
  const result = await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: resident.userId,
    residentEmail: resident.email,
    emailDomain: site.emailDomain,
  });
  return { demo, resident, result };
}

/** Everything the seed writes, as counts and a content fingerprint. */
async function snapshot(orgId: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const one = async (query: ReturnType<typeof sql>) =>
        (await tx.execute<Record<string, string | number>>(query)).rows;
      return {
        counts: (
          await one(sql`select
            (select count(*)::int from properties where org_id = ${orgId}) as properties,
            (select count(*)::int from blocks where org_id = ${orgId}) as blocks,
            (select count(*)::int from room_types where org_id = ${orgId}) as room_types,
            (select count(*)::int from rate_cards where org_id = ${orgId}) as rate_cards,
            (select count(*)::int from rooms where org_id = ${orgId}) as rooms,
            (select count(*)::int from beds where org_id = ${orgId}) as beds,
            (select count(*)::int from residents where org_id = ${orgId}) as residents,
            (select count(*)::int from invitations where org_id = ${orgId}) as invitations,
            (select count(*)::int from documents where org_id = ${orgId}) as documents,
            (select count(*)::int from audit_log where org_id = ${orgId}
               and action <> 'demo.seeded') as audit`)
        )[0],
        conditions: await one(
          sql`select condition, count(*)::int as n from beds where org_id = ${orgId}
               group by condition order by condition`,
        ),
        residents: await one(
          sql`select phone_e164, onboarding_status, verification_status, user_id is not null as linked,
                     updated_at::text as updated_at
                from residents where org_id = ${orgId} order by phone_e164`,
        ),
      };
    },
    database,
  );
}

describe("demo residents seed (AC11)", () => {
  it("creates the property, 30 beds in mixed conditions and 8 residents in mixed states", async () => {
    const { demo, result } = await seed();
    expect(result).toEqual({ propertyCreated: true, residentsCreated: 8 });
    const snap = await snapshot(demo.orgId);
    expect(snap.counts).toMatchObject({
      properties: 1,
      blocks: 2,
      room_types: 3,
      rate_cards: 3,
      rooms: 12,
      beds: 30,
      residents: 8,
      documents: 0,
    });
    // Mixed bed conditions and mixed resident states.
    expect(snap.conditions.map((c) => c.condition)).toEqual([
      "blocked",
      "cleaning",
      "maintenance",
      "ready",
    ]);
    expect(new Set(snap.residents.map((r) => r.onboarding_status))).toEqual(
      new Set(["not_invited", "invited", "in_progress", "submitted"]),
    );
    expect(new Set(snap.residents.map((r) => r.verification_status))).toEqual(
      new Set(["pending", "verified", "rejected"]),
    );
    // The demo resident account is linked to exactly one of them.
    expect(snap.residents.filter((r) => r.linked)).toHaveLength(1);
  });

  it("changes nothing when seeded again, and the demo resident sees their own profile", async () => {
    const { demo, resident } = await seed();
    const before = await snapshot(demo.orgId);
    const again = await seed();
    expect(again.result).toEqual({ propertyCreated: false, residentsCreated: 0 });
    expect(await snapshot(demo.orgId)).toEqual(before);

    const portal = await resolvePortalCtx(database, {
      sessionId: "s-demo-resident",
      userId: resident.userId,
      name: "Demo Resident",
      email: resident.email,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    });
    if (portal.status !== "ok") throw new Error("the demo resident has no portal context");
    const [own] = await withTenant(
      portal.ctx,
      (tx) =>
        tx
          .select({ id: schema.residents.id })
          .from(schema.residents)
          .where(eq(schema.residents.userId, resident.userId)),
      database,
    );
    const profile = await getOwnResident(portal.ctx, { residentId: own!.id }, { database });
    expect(profile).toMatchObject({
      fullName: "Ananya Nair",
      email: resident.email,
      onboardingStatus: "in_progress",
      nextStep: 2,
    });
  });
});
