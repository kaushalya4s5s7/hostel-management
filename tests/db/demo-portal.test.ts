import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoPortal, seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";

/** The portal's demo data (resident-portal-06, AC18): contacts and a former resident, once. */
vi.mock("next/server", () => ({ connection: async () => {} }));
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);

describe("demo portal data (AC18)", () => {
  // The seeded organisation is unique per run.
  // AC18
  it("adds contacts and a former resident, and a second run changes nothing", async () => {
    const site: DemoSite = {
      name: `Demo Portal ${run}`,
      slug: `demo-por-${run}`,
      emailDomain: `demo-por-${run}.example`,
    };
    const seeded = await seedDemo(database, site);
    const resident = seeded.accounts.find((a) => a.role === "resident")!;
    await seedDemoResidents(database, {
      orgId: seeded.orgId,
      residentUserId: resident.userId,
      residentEmail: resident.email,
      emailDomain: site.emailDomain,
    });
    const first = await seedDemoPortal(database, { orgId: seeded.orgId });
    expect(first.formerCreated).toBe(1);
    const second = await seedDemoPortal(database, { orgId: seeded.orgId });
    expect(second.formerCreated).toBe(0);
    await withTenant(
      { orgId: seeded.orgId },
      async (tx) => {
        const { rows } = await tx.execute<{ n: string }>(
          sql`select count(*)::text n from residents where status = 'checked_out'`,
        );
        expect(rows[0]!.n).toBe("1");
        const [p] = await tx
          .select()
          .from(schema.properties)
          .where(eq(schema.properties.code, "DEMO-1"));
        expect(p!.officePhone).toBe("+919800000001");
      },
      database,
    );
  });
});
