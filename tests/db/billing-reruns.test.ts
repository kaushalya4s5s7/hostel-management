import { sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { startCycleRun } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import {
  assertBillingInvariants,
  auditCount,
  billDeps,
  billingSite,
  clockOn,
  invoicesOf,
  LIMITS,
  placeStay,
  runCycle,
  runRow,
  wrapCycleHandler,
} from "../support/billing";
import { database, pool } from "../support/inventory";

/**
 * Re-running a cycle is safe (billing-03, AC7; spec "F7 AC: re-run creates no duplicates", N2,
 * ADR-008): the same run while queued or running, a second pass after completion, a chunk that
 * throws, a quarterly stay inside its quarter, and a stopped run resumed. After every case the
 * ledger's receivable equals the live invoices.
 */
afterAll(() => pool.end());

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

const jobsOf = async (org: { orgId: string }) =>
  Number(
    (
      await withTenant(
        org,
        (tx) =>
          tx.execute<{ n: string }>(
            sql`select count(*)::text as n from jobs where type = 'billing.cycle_run'`,
          ),
        database,
      )
    ).rows[0]!.n,
  );

async function residentsStays(
  site: Awaited<ReturnType<typeof billingSite>>,
  count: number,
  from = "2027-01-01",
) {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    ids.push(
      (
        await placeStay(site.org, {
          propertyId: site.propertyId,
          bedId: site.bedIds[i]!,
          from,
          ratePaise: 900_000 + i * 100,
        })
      ).residentId,
    );
  }
  return ids;
}

describe("starting a run that is already working (AC7)", () => {
  // AC7
  it("returns the same run while it is queued, with no second job", async () => {
    const site = await billingSite("rerun-queued", { beds: 2 });
    await residentsStays(site, 1);
    const clock = clockOn("2027-01-01");
    const first = await startCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock),
    );
    const second = await startCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock),
    );
    expect(first.existing).toBe(false);
    expect(second).toEqual({ ...first, existing: true });
    expect(await jobsOf(site.org)).toBe(1);
    expect(await auditCount(site.org, "cycle_run.started")).toBe(1);
  });

  // AC7
  it("returns the same run while it is running, then finishes it without duplicates", async () => {
    const site = await billingSite("rerun-running", { beds: 4 });
    await residentsStays(site, 3);
    const limits = { ...LIMITS, BILLING_CHUNK_SIZE: 1 };
    const clock = clockOn("2027-01-01");
    // Each chunk takes 300 ms, and the runner's budget is 100 ms: exactly one chunk runs. The
    // margin is wide so a loaded machine still claims the job inside the budget (it once took
    // more than 10 ms and the run stayed queued).
    restore = wrapCycleHandler((real) => async (tx, job, context) => {
      const result = await real(tx, job, context);
      await new Promise((resolve) => setTimeout(resolve, 300));
      return result;
    });
    const first = await startCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock, limits),
    );
    await runJobs({
      budgetMs: 100,
      only: [first.jobId!],
      orgId: site.org.orgId,
      clock,
      database,
      limits,
      services: { limits },
    });
    expect((await runRow(site.org, first.runId)).status).toBe("running");
    const again = await startCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock, limits),
    );
    expect(again).toMatchObject({ runId: first.runId, existing: true, status: "running", pass: 1 });
    expect(await jobsOf(site.org)).toBe(1);

    await runJobs({
      budgetMs: 30_000,
      only: [first.jobId!],
      orgId: site.org.orgId,
      clock,
      database,
      limits,
      services: { limits },
    });
    expect(await runRow(site.org, first.runId)).toMatchObject({
      status: "completed",
      residents_examined: 3,
      invoices_issued: 3,
    });
    expect((await invoicesOf(site.org)).filter((i) => i.kind === "cycle")).toHaveLength(3);
    await assertBillingInvariants(site.org);
  });
});

describe("a second pass (AC7)", () => {
  // AC7
  it("issues nothing for residents already invoiced and invoices only a resident checked in since", async () => {
    const site = await billingSite("rerun-pass", { beds: 4 });
    const [r1, r2] = await residentsStays(site, 2);
    const first = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-15"),
    );
    expect(await runRow(site.org, first.runId)).toMatchObject({
      status: "completed",
      invoices_issued: 2,
    });
    const before = await invoicesOf(site.org);

    // Nothing changed: another pass issues nothing.
    const idle = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-15"),
    );
    expect(idle).toMatchObject({ runId: first.runId, existing: false, pass: 2 });
    expect(await runRow(site.org, first.runId)).toMatchObject({
      status: "completed",
      pass: 2,
      residents_examined: 2,
      invoices_issued: 0,
      total_paise: "0",
    });
    expect(await invoicesOf(site.org)).toEqual(before);

    // A resident checked in since: only they are invoiced, by a third pass.
    const late = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[2]!,
      from: "2027-01-20",
      ratePaise: 900_000,
    });
    const third = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-21"),
    );
    expect(third.pass).toBe(3);
    const after = await invoicesOf(site.org);
    expect(after).toHaveLength(before.length + 1);
    const added = after.filter((i) => !before.some((b) => b.id === i.id));
    expect(added.map((i) => [i.resident_id, i.kind, i.total_paise])).toEqual([
      [late.residentId, "cycle", "348387"],
    ]);
    // R1 and R2 each still have exactly one cycle invoice for the period.
    for (const id of [r1!, r2!]) {
      expect((await invoicesOf(site.org, id)).filter((i) => i.kind === "cycle")).toHaveLength(1);
    }
    expect(await auditCount(site.org, "cycle_run.started")).toBe(3);
    await assertBillingInvariants(site.org);
  });
});

describe("a chunk that fails (AC7)", () => {
  // AC7
  it("rolls the chunk back whole, and the retried job finishes with each resident invoiced once", async () => {
    const site = await billingSite("rerun-throw", { beds: 6 });
    await residentsStays(site, 5);
    const limits = { ...LIMITS, BILLING_CHUNK_SIZE: 2 };
    const clock = clockOn("2027-01-01");
    let calls = 0;
    restore = wrapCycleHandler((real) => async (tx, job, context) => {
      calls += 1;
      const result = await real(tx, job, context);
      // The second chunk has billed its residents inside the transaction, then fails.
      if (calls === 2) throw new Error("the process died after billing the second chunk");
      return result;
    });
    const started = await startCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock, limits),
    );
    const work = () =>
      runJobs({
        budgetMs: 30_000,
        only: [started.jobId!],
        orgId: site.org.orgId,
        clock,
        database,
        limits,
        services: { limits },
      });
    await work();
    // Only the first chunk is committed: its two invoices and its progress. The failed chunk left
    // nothing behind, not even a number.
    expect((await invoicesOf(site.org)).map((i) => i.number)).toEqual(["INV-000001", "INV-000002"]);
    expect(await runRow(site.org, started.runId)).toMatchObject({
      status: "running",
      residents_examined: 2,
      invoices_issued: 2,
    });
    await assertBillingInvariants(site.org);

    // Backoff of two minutes: not due yet, then due.
    expect((await work()).processed).toBe(0);
    clock.advance(3 * 60_000);
    await work();
    expect(await runRow(site.org, started.runId)).toMatchObject({
      status: "completed",
      residents_examined: 5,
      invoices_issued: 5,
    });
    const cycle = (await invoicesOf(site.org)).filter((i) => i.kind === "cycle");
    expect(cycle).toHaveLength(5);
    expect(new Set(cycle.map((i) => i.resident_id)).size).toBe(5);
    expect(cycle.map((i) => i.number)).toEqual([
      "INV-000001",
      "INV-000002",
      "INV-000003",
      "INV-000004",
      "INV-000005",
    ]);
    await assertBillingInvariants(site.org);
  });

  // AC7
  it("ends failed when its job dies, and Resume starts a new pass that finishes it", async () => {
    const site = await billingSite("rerun-dead", { beds: 3 });
    await residentsStays(site, 2);
    const limits = { ...LIMITS, JOB_MAX_ATTEMPTS: 1 };
    const clock = clockOn("2027-01-01");
    restore = wrapCycleHandler(() => async () => {
      throw new Error("always failing for Resident 1 at +919100000001");
    });
    const started = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clock,
      limits,
    );
    const failed = await runRow(site.org, started.runId);
    expect(failed.status).toBe("failed");
    // The code or class name only: never the message with its personal data.
    expect(failed.last_error).toBe("Error");
    expect(failed.finished_at).not.toBeNull();
    expect(await invoicesOf(site.org)).toEqual([]);

    restore();
    restore = undefined;
    const resumed = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clock,
      limits,
    );
    expect(resumed).toMatchObject({ runId: started.runId, existing: false, pass: 2 });
    expect(await runRow(site.org, started.runId)).toMatchObject({
      status: "completed",
      pass: 2,
      last_error: null,
      invoices_issued: 2,
    });
    await assertBillingInvariants(site.org);
  });
});

describe("a quarterly stay (AC7)", () => {
  // AC7
  it("billed in January is skipped by the February and March runs, and billed again in April", async () => {
    const site = await billingSite("rerun-quarter", { beds: 2 });
    const { residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
      ratePaise: 800_000,
      cycle: "quarterly",
    });
    const ctx = site.org.ownerCtx;
    const run = (period: string) =>
      runCycle(site.org, ctx, site.propertyId, period, clockOn(period));
    await run("2027-01-01");
    const january = await invoicesOf(site.org, residentId);
    expect(january.map((i) => [i.kind, i.period_start, i.total_paise])).toEqual([
      ["cycle", "2027-01-01", "2400000"],
    ]);
    await assertBillingInvariants(site.org);

    for (const period of ["2027-02-01", "2027-03-01"]) {
      const started = await run(period);
      expect(await runRow(site.org, started.runId)).toMatchObject({
        status: "completed",
        residents_examined: 1,
        invoices_issued: 0,
      });
      expect(await invoicesOf(site.org, residentId)).toEqual(january);
      await assertBillingInvariants(site.org);
    }
    await run("2027-04-01");
    const all = await invoicesOf(site.org, residentId);
    expect(all.map((i) => [i.period_start, i.total_paise])).toEqual([
      ["2027-01-01", "2400000"],
      ["2027-04-01", "2400000"],
    ]);
    await assertBillingInvariants(site.org);
  });
});
