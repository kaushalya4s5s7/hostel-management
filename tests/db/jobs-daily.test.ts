import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { kickJobs, runJobs } from "@/server/jobs";
import { enqueue } from "@/server/jobs/queue";
import { registerJob } from "@/server/jobs/registry";
import { database, newOrg, pool, run, type Org } from "../support/inventory";
import { jobsOf } from "../support/communications";

/**
 * Daily jobs in the runner (communications-part-2-02, AC4, ADR-026): one job per organisation per
 * UTC day for a registered daily type, once the hour has passed; never from a kick.
 */
afterAll(() => pool.end());

const TYPE = `test.daily_${run}`;
const limits = { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 5, JOB_MAX_ATTEMPTS: 3 };
const services = { limits };

/** What each run of the test handler saw: the organisation it was given and the jobs RLS shows. */
const ran: { jobId: string; orgId: string; visibleOrgs: string[] }[] = [];

let orgA: Org;
let orgB: Org;

beforeAll(async () => {
  orgA = await newOrg("dailya");
  orgB = await newOrg("dailyb");
  registerJob(
    TYPE,
    async (tx, job) => {
      const { rows } = await tx.execute<{ org_id: string }>(
        sql`select distinct org_id from jobs where type = ${TYPE}`,
      );
      ran.push({ jobId: job.id, orgId: job.orgId, visibleOrgs: rows.map((r) => r.org_id) });
      return { done: true };
    },
    { daily: { hourUtc: 4 } },
  );
});

const runner = (org: Org, at: string, extra: Partial<Parameters<typeof runJobs>[0]> = {}) =>
  runJobs({
    budgetMs: 10_000,
    orgId: org.orgId,
    clock: fakeClock(at),
    database,
    limits,
    services,
    ...extra,
  });
const daily = (org: Org) => jobsOf(org.orgId, TYPE);

describe("daily jobs (AC4)", () => {
  // AC4
  it("makes no job at 03:59 UTC and exactly one per organisation at 04:00, then runs it", async () => {
    await runner(orgA, "2027-03-10T03:59:00Z");
    await runner(orgB, "2027-03-10T03:59:00Z");
    expect(await daily(orgA)).toHaveLength(0);
    expect(await daily(orgB)).toHaveLength(0);

    await runner(orgA, "2027-03-10T04:00:00Z");
    await runner(orgB, "2027-03-10T04:00:00Z");
    for (const org of [orgA, orgB]) {
      const jobs = await daily(org);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        dedup_key: `${TYPE}:2027-03-10`,
        payload: { date: "2027-03-10" },
        status: "succeeded",
      });
      expect(new Date(jobs[0]!.run_after).toISOString()).toBe("2027-03-10T04:00:00.000Z");
    }
    // Each ran in its own tenant: the handler saw only that organisation's rows.
    expect(ran).toHaveLength(2);
    for (const org of [orgA, orgB]) {
      const mine = ran.filter((r) => r.orgId === org.orgId);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.visibleOrgs).toEqual([org.orgId]);
    }
  });

  // AC4
  it("makes no second job the same day, even with two runners at once", async () => {
    await runner(orgA, "2027-03-10T09:00:00Z");
    await runner(orgA, "2027-03-10T23:59:00Z");
    expect(await daily(orgA)).toHaveLength(1);

    await Promise.all([runner(orgA, "2027-03-11T04:00:00Z"), runner(orgA, "2027-03-11T04:00:00Z")]);
    const jobs = await daily(orgA);
    expect(jobs.map((j) => j.dedup_key)).toEqual([`${TYPE}:2027-03-10`, `${TYPE}:2027-03-11`]);
    expect(ran.filter((r) => r.orgId === orgA.orgId)).toHaveLength(2);
  });

  // AC4
  it("makes a new job the next day at 04:00", async () => {
    await runner(orgB, "2027-03-11T04:00:00Z");
    const jobs = await daily(orgB);
    expect(jobs.map((j) => j.dedup_key)).toEqual([`${TYPE}:2027-03-10`, `${TYPE}:2027-03-11`]);
  });

  // AC4
  it("never makes one from a kick", async () => {
    const kicked = await withTenant(
      orgA,
      (tx) => enqueue(tx, { orgId: orgA.orgId, type: `test.kick_${run}`, maxAttempts: 3 }),
      database,
    );
    await kickJobs(orgA.orgId, [kicked], {
      clock: fakeClock("2027-03-20T04:00:00Z"),
      database,
      limits,
      services,
    });
    expect((await daily(orgA)).map((j) => j.dedup_key)).not.toContain(`${TYPE}:2027-03-20`);
    // A runner call that names its jobs is not the scheduler's call either.
    await runner(orgA, "2027-03-21T04:00:00Z", { only: [kicked] });
    expect((await daily(orgA)).map((j) => j.dedup_key)).not.toContain(`${TYPE}:2027-03-21`);
    // The scheduler's call does.
    await runner(orgA, "2027-03-22T04:00:00Z");
    expect((await daily(orgA)).map((j) => j.dedup_key)).toContain(`${TYPE}:2027-03-22`);
  });
});
