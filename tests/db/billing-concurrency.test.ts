import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startCycleRun } from "@/server/billing";
import { billChunk, loadPropertyContext } from "@/server/billing/engine";
import { handleCycleRun } from "@/server/billing/runs";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { appDatabaseUrl } from "../support/database";
import {
  assertBillingInvariants,
  billDeps,
  billingSite,
  clockOn,
  invoicesOf,
  LIMITS,
  placeStay,
  type Site,
} from "../support/billing";
import { pool } from "../support/inventory";

/**
 * Invariant 3 under concurrency (billing-02, AC8): five concurrent executions of one run's chunk
 * and five concurrent single-resident billings, each on its own connection, leave exactly one
 * live cycle invoice per (property, resident, period start), gap-free numbers and balanced
 * ledger transactions; the unique index refuses a second one from outside the services, and a
 * void one frees the key.
 */
const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

const clock = clockOn("2027-01-01");
let site: Site;
const residents: string[] = [];

beforeAll(async () => {
  site = await billingSite("conc", { beds: 8 });
  for (let i = 0; i < 7; i += 1) {
    const stay = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[i]!,
      from: "2027-01-01",
      ratePaise: 800_000 + i * 1_000,
      depositPaise: i % 2 === 0 ? 400_000 : 0,
    });
    residents.push(stay.residentId);
  }
});

describe("concurrent billing (AC8)", () => {
  // AC8
  it("five concurrent executions of one run's chunk (lease bypassed) bill each resident once", async () => {
    const limits = { ...LIMITS, BILLING_CHUNK_SIZE: 2 };
    const started = await startCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock, limits),
    );
    const job = {
      id: started.jobId!,
      orgId: site.org.orgId,
      type: "billing.cycle_run",
      payload: { runId: started.runId, pass: 1 },
      attempts: 0,
    };
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        withTenant(
          site.org,
          (tx) =>
            handleCycleRun(tx, job, { clock, deadline: Date.now() + 30_000, services: { limits } }),
          raceDatabase,
        ),
      ),
    );
    // Chunks of 2: three full chunks and a last one of 1 finish the 7 residents; the rest are no-ops.
    expect(results.filter((r) => r.done).length).toBeGreaterThanOrEqual(1);

    const cycle = (await invoicesOf(site.org)).filter((i) => i.kind === "cycle");
    expect(cycle).toHaveLength(7);
    expect(new Set(cycle.map((i) => i.resident_id)).size).toBe(7);
    const run = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ status: string; residents_examined: number; invoices_issued: number }>(
          sql`select status, residents_examined, invoices_issued from cycle_runs where id = ${started.runId}`,
        ),
      raceDatabase,
    );
    expect(run.rows[0]).toMatchObject({ status: "completed", residents_examined: 7 });
    // 7 cycle invoices and 4 deposit invoices (residents 0, 2, 4, 6).
    expect(run.rows[0]!.invoices_issued).toBe(11);
    await assertBillingInvariants(site.org);
  });

  // AC8
  it("five concurrent billings of one resident issue exactly one cycle invoice, with gap-free numbers", async () => {
    const other = await billingSite("conc2", { beds: 2 });
    const { residentId } = await placeStay(other.org, {
      propertyId: other.propertyId,
      bedId: other.bedIds[0]!,
      from: "2027-01-01",
      depositPaise: 300_000,
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        withTenant(
          other.org,
          async (tx) => {
            const property = await loadPropertyContext(tx, other.org.orgId, other.propertyId);
            return billChunk(
              tx,
              {
                property,
                periodStart: "2027-01-01",
                actor: { userId: other.org.ownerId, role: "owner" },
                runId: null,
                jobId: null,
                now: clock.now(),
              },
              [residentId],
            );
          },
          raceDatabase,
        ),
      ),
    );
    expect(results.map((r) => r.invoices).sort()).toEqual([0, 0, 0, 0, 2]);
    const invoices = await invoicesOf(other.org, residentId);
    expect(invoices.filter((i) => i.kind === "cycle")).toHaveLength(1);
    expect(invoices.filter((i) => i.kind === "deposit")).toHaveLength(1);
    await assertBillingInvariants(other.org);
  });

  // AC8
  it("refuses a second live cycle invoice for the same key from outside the services, and a void one frees the key", async () => {
    const [existing] = (await invoicesOf(site.org)).filter((i) => i.kind === "cycle");
    const insert = (number: string) =>
      withTenant(
        site.org,
        (tx) =>
          tx.execute(sql`
            insert into invoices (org_id, property_id, resident_id, number, kind, period_start,
                                  issue_date, due_date, total_paise, snapshot)
            values (${site.org.orgId}, ${existing!.property_id}, ${existing!.resident_id}, ${number},
                    'cycle', '2027-01-01', '2027-01-01', '2027-01-01', 0, '{}'::jsonb)`),
        raceDatabase,
      );
    await expect(insert("INV-DUP-1")).rejects.toMatchObject({
      cause: { code: "23505", constraint: "invoices_cycle_key" },
    });

    // Voiding the first (as the services do) frees the key; the second may then be inserted.
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`
          update invoices set status = 'void', voided_at = now(), voided_by = ${site.org.ownerId},
                              void_reason = 'test'
           where id = ${existing!.id}`),
      raceDatabase,
    );
    await expect(insert("INV-DUP-2")).resolves.toBeDefined();
    // And that one is live again: a third is refused.
    await expect(insert("INV-DUP-3")).rejects.toMatchObject({
      cause: { code: "23505", constraint: "invoices_cycle_key" },
    });
  });
});
