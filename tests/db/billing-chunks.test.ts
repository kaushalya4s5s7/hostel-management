import { Client } from "pg";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { continueCycleRun, startCycleRun } from "@/server/billing";
import { runJobs } from "@/server/jobs";
import { kickJobs } from "@/server/jobs";
import {
  assertBillingInvariants,
  billDeps,
  billingSite,
  clockOn,
  invoicesOf,
  LIMITS,
  placeStay,
  runRow,
  wrapCycleHandler,
} from "../support/billing";
import { adminDatabaseUrl } from "../support/database";
import { database, pool } from "../support/inventory";

/**
 * Chunking (billing-03, AC9; doc 02 §2.4): `BILLING_CHUNK_SIZE` residents per transaction, the
 * run's progress visible after each chunk, a kick that stops at its budget and a runner that
 * finishes the rest later.
 */
afterAll(() => pool.end());

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

async function site(label: string, residents: number) {
  const s = await billingSite(label, { beds: residents + 1 });
  for (let i = 0; i < residents; i += 1) {
    await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[i]!,
      from: "2027-01-01",
      ratePaise: 900_000,
    });
  }
  return s;
}

describe("chunks (AC9)", () => {
  // AC9
  it("commits three chunks of two for five residents, with the progress visible after each", async () => {
    const s = await site("chunks3", 5);
    const limits = { ...LIMITS, BILLING_CHUNK_SIZE: 2 };
    const clock = clockOn("2027-01-01");
    const seen: [string, number, number][] = [];
    let calls = 0;
    const started = await startCycleRun(
      s.org.ownerCtx,
      { propertyId: s.propertyId, periodStart: "2027-01-01" },
      billDeps(clock, limits),
    );
    // Before each chunk, what a reader sees (committed rows): the previous chunks' progress.
    restore = wrapCycleHandler((real) => async (tx, job, context) => {
      calls += 1;
      // Read outside the tenant (a nested withTenant is refused), as the administrator.
      const admin = new Client({ connectionString: adminDatabaseUrl() });
      await admin.connect();
      try {
        const { rows } = await admin.query<{ status: string; examined: number; issued: number }>(
          "select status, residents_examined as examined, invoices_issued as issued from cycle_runs where id = $1",
          [started.runId],
        );
        seen.push([rows[0]!.status, rows[0]!.examined, rows[0]!.issued]);
      } finally {
        await admin.end();
      }
      return real(tx, job, context);
    });
    await runJobs({
      budgetMs: 30_000,
      only: [started.jobId!],
      orgId: s.org.orgId,
      clock,
      database,
      limits,
      services: { limits },
    });
    expect(calls).toBe(3);
    expect(seen).toEqual([
      ["queued", 0, 0],
      ["running", 2, 2],
      ["running", 4, 4],
    ]);
    expect(await runRow(s.org, started.runId)).toMatchObject({
      status: "completed",
      residents_examined: 5,
      invoices_issued: 5,
      total_paise: "4500000",
    });
    await assertBillingInvariants(s.org);
  });

  // AC9
  it("with a kick budget smaller than the work, answers with partial progress and lets the runner finish later", async () => {
    const s = await site("chunkskick", 6);
    const limits = { ...LIMITS, BILLING_CHUNK_SIZE: 1, JOB_KICK_SECONDS: 1 };
    const clock = clockOn("2027-01-01");
    restore = wrapCycleHandler((real) => async (tx, job, context) => {
      const result = await real(tx, job, context);
      await new Promise((resolve) => setTimeout(resolve, 60));
      return result;
    });
    const started = await startCycleRun(
      s.org.ownerCtx,
      { propertyId: s.propertyId, periodStart: "2027-01-01" },
      billDeps(clock, limits),
    );
    // The kick of the action, with a budget (100 ms) smaller than the six chunks (about 360 ms).
    const startedAt = Date.now();
    const kicked = await kickJobs(s.org.orgId, [started.jobId!], {
      budgetMs: 100,
      clock,
      database,
      limits,
      services: { limits },
    });
    const elapsed = Date.now() - startedAt;
    // It never runs longer than its budget plus one chunk (60 ms plus the chunk's own work).
    expect(elapsed).toBeLessThan(100 + 60 + 400);
    expect(kicked!.remaining).toBe(1);
    const partial = await runRow(s.org, started.runId);
    expect(partial.status).toBe("running");
    expect(partial.residents_examined).toBeGreaterThan(0);
    expect(partial.residents_examined).toBeLessThan(6);
    // `continueCycleRun` (the poll) tells the page which job to kick.
    expect(
      await continueCycleRun(s.org.ownerCtx, { runId: started.runId }, billDeps(clock, limits)),
    ).toEqual({
      runId: started.runId,
      status: "running",
      jobId: started.jobId,
    });

    // A later runner call finishes the rest, without duplicates.
    const rest = await runJobs({
      budgetMs: 30_000,
      orgId: s.org.orgId,
      only: [started.jobId!],
      clock,
      database,
      limits,
      services: { limits },
    });
    expect(rest.remaining).toBe(0);
    expect(await runRow(s.org, started.runId)).toMatchObject({
      status: "completed",
      residents_examined: 6,
      invoices_issued: 6,
    });
    expect((await invoicesOf(s.org)).filter((i) => i.kind === "cycle")).toHaveLength(6);
    // A finished run has nothing left to kick.
    expect(
      (await continueCycleRun(s.org.ownerCtx, { runId: started.runId }, billDeps(clock, limits)))
        .jobId,
    ).toBeNull();
    await assertBillingInvariants(s.org);
  });

  // AC9: a pilot-sized run finishes inside one kick with the default chunk size.
  it("finishes a small run in one chunk with the default chunk size", async () => {
    const s = await site("chunks1", 3);
    const clock = clockOn("2027-01-01");
    let calls = 0;
    restore = wrapCycleHandler((real) => async (tx, job, context) => {
      calls += 1;
      return real(tx, job, context);
    });
    const started = await startCycleRun(
      s.org.ownerCtx,
      { propertyId: s.propertyId, periodStart: "2027-01-01" },
      billDeps(clock),
    );
    await kickJobs(s.org.orgId, [started.jobId!], {
      clock,
      database,
      limits: LIMITS,
      services: { limits: LIMITS },
    });
    expect(calls).toBe(1);
    expect((await runRow(s.org, started.runId)).status).toBe("completed");
  });
});
