import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { newBigOrg, newProperty, newResident } from "../support/allocation";
import { appDatabaseUrl } from "../support/database";
import { database, newOrg, pool, type Org } from "../support/inventory";
import { tablesMissingRls } from "../support/rls-catalogue";

/**
 * Invariant 1 in the database (allocation-and-check-in-01, AC6): as app_rw inside `withTenant`
 * and bypassing the services, a second active stay or hold overlapping on one bed, or a second
 * active stay for one resident, fails with an exclusion violation; non-overlapping periods and
 * cancelled, expired or ended rows don't conflict.
 */
afterAll(() => pool.end());

type Kind = "hold" | "stay";
type Status = "active" | "ended" | "cancelled" | "expired";

describe("the stays exclusion constraints (AC6)", () => {
  let org: Org;
  let propertyId: string;
  let beds: string[];

  beforeAll(async () => {
    org = await newBigOrg("constraints");
    const property = await newProperty(org, "CN-1", 12);
    propertyId = property.propertyId;
    beds = property.bedIds;
  });

  /** A raw insert, the way a buggy writer would do it: no service, no lock, no pre-check. */
  async function insert(
    residentId: string,
    bedId: string,
    period: string,
    kind: Kind = "stay",
    status: Status = "active",
    orgOf: Org = org,
  ) {
    return withTenant(
      orgOf.ownerCtx,
      (tx) =>
        tx.execute(sql`
          insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period,
                             hold_expires_at, monthly_rate_paise, deposit_paise, billing_cycle)
          values (${orgOf.orgId}, ${propertyId}, ${residentId}, ${bedId}, ${kind}, ${status},
                  ${period}::daterange,
                  ${kind === "hold" ? sql`now() + interval '1 hour'` : sql`null`},
                  ${kind === "stay" ? 100000 : null}, ${kind === "stay" ? 200000 : null},
                  ${kind === "stay" ? "monthly" : null})`),
      database,
    );
  }

  const exclusion = (name: string) => ({ cause: { code: "23P01", constraint: name } });

  // AC6
  it("a second active stay on a bed for overlapping dates fails", async () => {
    const [a, b] = [await newResident(org), await newResident(org)];
    await insert(a, beds[0]!, "[2026-12-10,)");
    await expect(insert(b, beds[0]!, "[2026-12-20,)")).rejects.toMatchObject(
      exclusion("stays_bed_no_overlap"),
    );
  });

  // AC6
  it("a hold overlapping a stay (either way round) fails", async () => {
    const [a, b, c] = [await newResident(org), await newResident(org), await newResident(org)];
    await insert(a, beds[1]!, "[2026-12-10,)", "stay");
    await expect(insert(b, beds[1]!, "[2026-12-15,)", "hold")).rejects.toMatchObject(
      exclusion("stays_bed_no_overlap"),
    );
    await insert(b, beds[2]!, "[2026-12-10,)", "hold");
    await expect(insert(c, beds[2]!, "[2026-12-10,)", "stay")).rejects.toMatchObject(
      exclusion("stays_bed_no_overlap"),
    );
    await expect(insert(c, beds[2]!, "[2026-12-12,)", "hold")).rejects.toMatchObject(
      exclusion("stays_bed_no_overlap"),
    );
  });

  // AC6
  it("a second active stay for one resident on another bed fails", async () => {
    const a = await newResident(org);
    await insert(a, beds[3]!, "[2026-12-10,)");
    await expect(insert(a, beds[4]!, "[2026-12-12,)")).rejects.toMatchObject(
      exclusion("stays_resident_no_overlap"),
    );
  });

  // AC6
  it("a resident with a stay may hold another bed (the target of a transfer)", async () => {
    const a = await newResident(org);
    await insert(a, beds[5]!, "[2026-12-10,)", "stay");
    await expect(insert(a, beds[6]!, "[2026-12-12,)", "hold")).resolves.toBeDefined();
  });

  // AC6
  it("non-overlapping periods don't conflict (a stay ending where the next begins)", async () => {
    const [a, b] = [await newResident(org), await newResident(org)];
    await insert(a, beds[7]!, "[2026-12-01,2026-12-10)");
    await expect(insert(b, beds[7]!, "[2026-12-10,)")).resolves.toBeDefined();
    // the same resident may have an ended stay and a new one
    const c = await newResident(org);
    await insert(c, beds[8]!, "[2026-11-01,2026-11-20)");
    await expect(insert(c, beds[9]!, "[2026-11-20,)")).resolves.toBeDefined();
  });

  // AC6
  it("cancelled, expired and ended rows never conflict with an active one", async () => {
    const bed = beds[10]!;
    for (const [status, kind] of [
      ["cancelled", "stay"],
      ["expired", "hold"],
      ["ended", "stay"],
      ["cancelled", "hold"],
    ] as const) {
      await insert(await newResident(org), bed, "[2026-12-10,)", kind, status);
    }
    const resident = await newResident(org);
    await expect(insert(resident, bed, "[2026-12-10,)")).resolves.toBeDefined();
    // and the resident's own old rows don't count against a new active stay
    await insert(resident, beds[11]!, "[2026-12-10,)", "stay", "cancelled");
    await insert(resident, beds[11]!, "[2026-12-10,)", "stay", "ended");
  });

  // AC6
  it("a hold needs an expiry, a period needs a lower bound, a stay needs its terms", async () => {
    const a = await newResident(org);
    const bad = (values: ReturnType<typeof sql>) =>
      withTenant(org.ownerCtx, (tx) => tx.execute(values), database);
    await expect(
      bad(sql`insert into stays (org_id, property_id, resident_id, bed_id, kind, period)
              values (${org.orgId}, ${propertyId}, ${a}, ${beds[0]!}, 'hold', '[2027-01-01,)')`),
    ).rejects.toMatchObject({ cause: { code: "23514", constraint: "stays_hold_has_expiry" } });
    await expect(
      bad(sql`insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period,
                                 hold_expires_at)
              values (${org.orgId}, ${propertyId}, ${a}, ${beds[0]!}, 'hold', 'cancelled',
                      '(,2027-01-01)', now())`),
    ).rejects.toMatchObject({ cause: { code: "23514", constraint: "stays_period_valid" } });
    await expect(
      bad(sql`insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period)
              values (${org.orgId}, ${propertyId}, ${a}, ${beds[0]!}, 'stay', 'cancelled',
                      '[2027-01-01,)')`),
    ).rejects.toMatchObject({ cause: { code: "23514", constraint: "stays_stay_has_terms" } });
  });

  // AC6: a row can't point across properties or tenants
  it("a bed outside the stay's property, or another organisation's, is refused", async () => {
    const other = await newProperty(org, "CN-2", 2);
    const a = await newResident(org);
    await expect(insert(a, other.bedIds[0]!, "[2027-01-01,)")).rejects.toMatchObject({
      cause: { code: "23503", constraint: "stays_bed_fk" },
    });
    const stranger = await newOrg("constraints-other");
    await expect(
      insert(a, beds[0]!, "[2027-01-01,)", "stay", "active", stranger),
    ).rejects.toBeDefined();
  });
});

describe("stays isolation (AC17)", () => {
  // AC17: the stays table has RLS enabled and forced, with only the tenant_isolation policy
  it("stays has RLS enabled and forced, and is not among the tables missing it", async () => {
    const app = new Client({ connectionString: appDatabaseUrl() });
    await app.connect();
    try {
      expect(await tablesMissingRls(app)).not.toContain("public.stays");
      const { rows } = await app.query<{ rls: boolean; forced: boolean; policies: string[] }>(
        `select c.relrowsecurity as rls, c.relforcerowsecurity as forced,
                coalesce(array_agg(p.polname::text) filter (where p.polname is not null), '{}'::text[]) as policies
           from pg_class c left join pg_policy p on p.polrelid = c.oid
          where c.oid = 'public.stays'::regclass
          group by c.relrowsecurity, c.relforcerowsecurity`,
      );
      expect(rows[0]).toEqual({ rls: true, forced: true, policies: ["tenant_isolation"] });
    } finally {
      await app.end();
    }
  });
});
