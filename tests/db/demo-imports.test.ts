import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { seedDemoStays } from "@/server/allocation/demo";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { importReport } from "@/server/imports";
import { seedDemoImports } from "@/server/imports/demo";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";
import { IMPORT_LIMITS } from "../support/imports";

/**
 * The demo imports (bulk-import-05, AC17; ADR-017), against the real database as app_rw: one
 * committed residents batch with its report and one validated inventory batch waiting to be
 * committed, both through the real pipeline from the bundled sample files; seeding again adds
 * nothing.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const limits = { ...IMPORT_LIMITS };

async function seed(label: string) {
  const site: DemoSite = {
    name: `Demo Import ${label} ${run}`,
    slug: `demo-imp-${label}-${run}`,
    emailDomain: `${label}-${run}.demo-imp.example`,
  };
  const demo = await seedDemo(database, site);
  const resident = demo.accounts.find((a) => a.role === "resident")!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: resident.userId,
    residentEmail: resident.email,
    emailDomain: site.emailDomain,
  });
  await seedDemoStays(database, { orgId: demo.orgId });
  return { demo, imports: await seedDemoImports(database, { orgId: demo.orgId }, limits) };
}

const rows = <T extends Record<string, unknown>>(orgId: string, query: ReturnType<typeof sql>) =>
  withTenant({ orgId }, async (tx) => (await tx.execute<T>(query)).rows, database);

describe("the demo imports (AC17)", () => {
  // AC17
  it("has a committed residents batch with its report and a validated inventory batch", async () => {
    const { demo, imports } = await seed("a");
    expect(imports.batchesCreated).toBe(2);
    const batches = await rows<{
      id: string;
      kind: string;
      status: string;
      counts: Record<string, number>;
    }>(demo.orgId, sql`select id, kind, status, counts from import_batches order by kind`);
    expect(batches.map((b) => [b.kind, b.status])).toEqual([
      ["inventory", "validated"],
      ["residents", "committed"],
    ]);
    const inventory = batches[0]!;
    expect(inventory.counts).toMatchObject({ valid: 6, invalid: 0, duplicate: 0, exists: 0 });
    expect(inventory.counts.blockingError).toBeUndefined();
    expect(batches[1]!.counts).toMatchObject({ created: 6, failed: 0 });

    const created = await rows<{ n: number }>(
      demo.orgId,
      sql`select count(*)::int as n from residents where full_name in ('Isha Kapoor', 'Nikhil Rao')`,
    );
    expect(created[0]!.n).toBe(2);
    // Every audit row of the seed is the system's, like the other demo seeds.
    const actors = await rows<{ actor_user_id: string | null }>(
      demo.orgId,
      sql`select actor_user_id from audit_log where action like 'import_batch.%' or action = 'resident.created'`,
    );
    expect(actors.length).toBeGreaterThan(8);
    expect(actors.every((r) => r.actor_user_id === null)).toBe(true);
    // Nothing of the inventory batch is committed yet.
    const beds = await rows<{ n: number }>(
      demo.orgId,
      sql`select count(*)::int as n from beds where code like 'C30%'`,
    );
    expect(beds[0]!.n).toBe(0);

    // The report exists (the owner reads it through the service).
    const owner = (
      await rows<{ id: string; user_id: string }>(
        demo.orgId,
        sql`select id, user_id from memberships where role = 'owner'`,
      )
    )[0]!;
    const report = await importReport(
      {
        userId: owner.user_id,
        orgId: demo.orgId,
        role: "owner",
        membershipId: owner.id,
        propertyScope: "all",
      },
      { batchId: batches[1]!.id },
      { database },
    );
    expect(new TextDecoder().decode(report.bytes)).toContain("Isha Kapoor");
  });

  // AC17
  it("adds nothing when seeded again", async () => {
    const { demo } = await seed("b");
    const snapshot = () =>
      rows(
        demo.orgId,
        sql`select (select count(*) from import_batches)::int as batches,
                   (select count(*) from import_rows)::int as rows,
                   (select count(*) from residents)::int as residents,
                   (select count(*) from jobs)::int as jobs,
                   (select count(*) from audit_log)::int as audit`,
      );
    const before = await snapshot();
    const again = await seedDemoImports(database, { orgId: demo.orgId }, limits);
    expect(again).toEqual({ batchesCreated: 0 });
    expect(await snapshot()).toEqual(before);
  });
});
