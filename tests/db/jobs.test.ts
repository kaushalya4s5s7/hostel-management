import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { enqueue } from "@/server/jobs/queue";
import { registerJob } from "@/server/jobs/registry";
import { runJobs } from "@/server/jobs/runner";
import { adminDatabaseUrl } from "../support/database";
import { database, newOrg, pool, type Org } from "../support/inventory";

/**
 * The job runner and outbox against the real database (billing-01, AC1, AC2 isolation):
 * enqueue commits or rolls back with the caller's transaction, dedup, due jobs only, retry with
 * backoff then dead, continuation, lease expiry, concurrent runners, and RLS on `jobs`.
 */
afterAll(() => pool.end());

const limits = { JOB_BATCH_SECONDS: 40, JOB_MAX_ATTEMPTS: 3 };
let org: Org;
let other: Org;
let admin: Client;

beforeAll(async () => {
  org = await newOrg("jobsa");
  other = await newOrg("jobsb");
  admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
});
afterAll(() => admin.end());

interface Row {
  id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  run_after: Date;
  locked_until: Date | null;
}
async function row(id: string): Promise<Row> {
  const { rows } = await admin.query<Row>(
    "select id, status, attempts, last_error, run_after, locked_until from jobs where id = $1",
    [id],
  );
  return rows[0]!;
}
async function countJobs(type: string): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    "select count(*)::text as n from jobs where type = $1 and org_id = $2",
    [type, org.orgId],
  );
  return Number(rows[0]!.n);
}

const make = (type: string, extra: Partial<Parameters<typeof enqueue>[1]> = {}) =>
  withTenant(
    org,
    (tx) => enqueue(tx, { orgId: org.orgId, type, maxAttempts: 3, ...extra }),
    database,
  );
const clockAt = (iso = "2030-01-01T00:00:00Z") => fakeClock(iso);
const run = (clock: ReturnType<typeof clockAt>, only: string[]) =>
  runJobs({ budgetMs: 5000, only, orgId: org.orgId, clock, database, limits });

describe("enqueue (AC1)", () => {
  // AC1
  it("commits with the transaction and leaves nothing when it rolls back", async () => {
    const type = "test.outbox";
    const kept = await withTenant(
      org,
      async (tx) => enqueue(tx, { orgId: org.orgId, type, payload: { a: 1 }, maxAttempts: 3 }),
      database,
    );
    expect((await row(kept)).status).toBe("queued");
    await expect(
      withTenant(
        org,
        async (tx) => {
          await enqueue(tx, { orgId: org.orgId, type, maxAttempts: 3 });
          throw new Error("business change failed");
        },
        database,
      ),
    ).rejects.toThrow("business change failed");
    expect(await countJobs(type)).toBe(1);
  });

  // AC1
  it("returns the first job for a second enqueue with the same dedup key, in any transaction", async () => {
    const key = `dedup-${randomUUID()}`;
    const first = await make("test.dedup", { dedupKey: key });
    const second = await make("test.dedup", { dedupKey: key });
    expect(second).toBe(first);
    // Within one transaction too.
    const both = await withTenant(
      org,
      async (tx) => [
        await enqueue(tx, { orgId: org.orgId, type: "test.dedup", dedupKey: key, maxAttempts: 3 }),
        await enqueue(tx, { orgId: org.orgId, type: "test.dedup", dedupKey: key, maxAttempts: 3 }),
      ],
      database,
    );
    expect(both).toEqual([first, first]);
    expect(await countJobs("test.dedup")).toBe(1);
    // A different key is another job; no key never conflicts.
    expect(await make("test.dedup", { dedupKey: `${key}-b` })).not.toBe(first);
    const a = await make("test.dedup");
    expect(await make("test.dedup")).not.toBe(a);
  });

  // AC1
  it("refuses a type that is not <feature>.<name>", async () => {
    await expect(make("nodot")).rejects.toThrow();
    await expect(make("Bad.Type")).rejects.toThrow();
  });
});

describe("runJobs (AC1)", () => {
  // AC1
  it("runs only jobs whose run_after has passed and marks them succeeded", async () => {
    const seen: string[] = [];
    registerJob("test.due", async (_tx, job) => {
      seen.push(job.id);
      return { done: true };
    });
    const clock = clockAt();
    const now = clock.now();
    const due = await make("test.due", { runAfter: new Date(now.getTime() - 1000) });
    const later = await make("test.due", { runAfter: new Date(now.getTime() + 60_000) });

    const first = await run(clock, [due, later]);
    expect(first).toEqual({ processed: 1, remaining: 0 });
    expect(seen).toEqual([due]);
    expect((await row(due)).status).toBe("succeeded");
    expect((await row(later)).status).toBe("queued");

    clock.advance(59_999);
    expect((await run(clock, [later])).processed).toBe(0);
    clock.advance(1);
    expect((await run(clock, [later])).processed).toBe(1);
    expect((await row(later)).status).toBe("succeeded");
    expect(seen).toEqual([due, later]);
    // A finished job is never run again.
    expect((await run(clock, [due, later])).processed).toBe(0);
  });

  // AC1
  it("re-queues a throwing handler with backoff, counts attempts, and ends dead with a last_error free of personal data", async () => {
    let calls = 0;
    registerJob("test.fails", async () => {
      calls += 1;
      throw new Error("could not mail alice@example.com on +919876543210");
    });
    const clock = clockAt();
    const id = await make("test.fails");

    expect((await run(clock, [id])).processed).toBe(1);
    let state = await row(id);
    expect([state.status, state.attempts]).toEqual(["queued", 1]);
    // Backoff min(2^1, 60) minutes after the failure.
    expect(state.run_after.getTime()).toBe(clock.now().getTime() + 2 * 60_000);
    // Not due before then.
    expect((await run(clock, [id])).processed).toBe(0);

    clock.advance(2 * 60_000);
    await run(clock, [id]);
    state = await row(id);
    expect([state.status, state.attempts]).toEqual(["queued", 2]);
    expect(state.run_after.getTime()).toBe(clock.now().getTime() + 4 * 60_000);

    clock.advance(4 * 60_000);
    await run(clock, [id]);
    state = await row(id);
    // max_attempts = 3: dead, and never run again.
    expect([state.status, state.attempts]).toEqual(["dead", 3]);
    expect(state.last_error).toBe("Error");
    expect(state.last_error).not.toMatch(/alice|9876543210|mail/);
    clock.advance(24 * 3600_000);
    expect((await run(clock, [id])).processed).toBe(0);
    expect(calls).toBe(3);
  });

  // AC1
  it("caps the backoff at 60 minutes", async () => {
    registerJob("test.failslong", async () => {
      throw new Error("x");
    });
    const clock = clockAt();
    const id = await make("test.failslong", { maxAttempts: 20 });
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      await run(clock, [id]);
      const state = await row(id);
      const minutes = Math.min(2 ** attempt, 60);
      expect(state.run_after.getTime()).toBe(clock.now().getTime() + minutes * 60_000);
      clock.advance(minutes * 60_000);
    }
  });

  // AC1: a type this process doesn't know (a newer deploy's job) waits, it isn't burned.
  it("leaves a job of an unknown type queued, without counting an attempt", async () => {
    const clock = clockAt();
    const id = await make("test.nohandler");
    expect(await run(clock, [id])).toEqual({ processed: 0, remaining: 0 });
    const state = await row(id);
    expect([state.status, state.attempts, state.last_error]).toEqual(["queued", 0, null]);
  });

  // AC1
  it("re-queues a handler that reports more to do without counting an attempt", async () => {
    let calls = 0;
    registerJob("test.chunked", async () => {
      calls += 1;
      return { done: calls >= 3 };
    });
    const clock = clockAt();
    const id = await make("test.chunked");
    const result = await run(clock, [id]);
    // Continued within the same budget, three handler calls, one job.
    expect(calls).toBe(3);
    expect(result.processed).toBe(3);
    const state = await row(id);
    expect([state.status, state.attempts]).toEqual(["succeeded", 0]);
  });

  // AC1
  it("stops a chunked job at the budget and leaves it queued for the next call", async () => {
    let calls = 0;
    registerJob("test.endless", async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { done: false };
    });
    const clock = clockAt();
    const id = await make("test.endless");
    const result = await runJobs({
      budgetMs: 100,
      only: [id],
      orgId: org.orgId,
      clock,
      database,
      limits,
    });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(10);
    expect(result.remaining).toBe(1);
    expect((await row(id)).status).toBe("queued");
  });

  // AC1
  it("claims a running job again once its lease has expired, not before", async () => {
    let calls = 0;
    registerJob("test.lease", async () => {
      calls += 1;
      return { done: true };
    });
    const clock = clockAt();
    const id = await make("test.lease");
    // A crashed runner left it running; the lease is 2 × JOB_BATCH_SECONDS = 80 s.
    await admin.query("update jobs set status = 'running', locked_until = $2 where id = $1", [
      id,
      new Date(clock.now().getTime() + 80_000),
    ]);
    expect((await run(clock, [id])).processed).toBe(0);
    clock.advance(80_001);
    expect((await run(clock, [id])).processed).toBe(1);
    expect(calls).toBe(1);
    expect((await row(id)).status).toBe("succeeded");
  });

  // AC1: the lease is taken at claim time.
  it("leases a claimed job for 2 x JOB_BATCH_SECONDS while it runs", async () => {
    let lockedUntil: Date | null = null;
    const clock = clockAt();
    registerJob("test.leasing", async (_tx, job) => {
      lockedUntil = (await row(job.id)).locked_until;
      return { done: true };
    });
    const id = await make("test.leasing");
    await run(clock, [id]);
    expect(lockedUntil).not.toBeNull();
    expect((lockedUntil as unknown as Date).getTime()).toBe(clock.now().getTime() + 80_000);
  });

  // AC1
  it("never runs one job twice when two runners race on separate connections", async () => {
    const counts = new Map<string, number>();
    registerJob("test.race", async (_tx, job) => {
      counts.set(job.id, (counts.get(job.id) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { done: true };
    });
    const clock = clockAt();
    const ids: string[] = [];
    for (let i = 0; i < 8; i += 1) ids.push(await make("test.race"));
    const results = await Promise.all([run(clock, ids), run(clock, ids), run(clock, ids)]);
    expect(results.reduce((sum, r) => sum + r.processed, 0)).toBe(8);
    expect([...counts.keys()].sort()).toEqual([...ids].sort());
    for (const id of ids) {
      expect(counts.get(id)).toBe(1);
      expect((await row(id)).status).toBe("succeeded");
    }
  });

  // AC1
  it("records a success and the handler's writes in one transaction", async () => {
    const clock = clockAt();
    registerJob("test.atomic", async (tx) => {
      await tx.execute(sql`select 1`);
      throw new Error("after some work");
    });
    const id = await make("test.atomic");
    await run(clock, [id]);
    // The throw rolled the handler's transaction back: the outcome is the failure, not success.
    expect((await row(id)).status).toBe("queued");
  });

  // AC1: the counts the route reports.
  it("reports the due jobs left after its budget", async () => {
    registerJob("test.slowmany", async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { done: true };
    });
    const clock = clockAt();
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await make("test.slowmany"));
    const first = await runJobs({
      budgetMs: 100,
      only: ids,
      orgId: org.orgId,
      clock,
      database,
      limits,
    });
    expect(first.processed).toBeGreaterThan(0);
    expect(first.processed + first.remaining).toBe(6);
    const rest = await run(clock, ids);
    expect(rest.remaining).toBe(0);
  });
});

describe("jobs and tenant isolation (AC2)", () => {
  // AC2
  it("hides another organisation's jobs and refuses to insert, update or claim them", async () => {
    const id = await make("test.private");
    // Organisation B sees none of A's jobs.
    const seen = await withTenant(
      other,
      (tx) => tx.execute<{ id: string }>(sql`select id from jobs where id = ${id}`),
      database,
    );
    expect(seen.rows).toHaveLength(0);
    const all = await withTenant(
      other,
      (tx) => tx.execute<{ org_id: string }>(sql`select org_id from jobs`),
      database,
    );
    expect(all.rows.every((r) => r.org_id === other.orgId)).toBe(true);

    // It can't insert for A ...
    await expect(
      withTenant(
        other,
        (tx) => enqueue(tx, { orgId: org.orgId, type: "test.private", maxAttempts: 3 }),
        database,
      ),
    ).rejects.toThrow();
    // ... update A's job (no row matches) ...
    const updated = await withTenant(
      other,
      (tx) => tx.execute(sql`update jobs set status = 'dead' where id = ${id}`),
      database,
    );
    expect(updated.rowCount).toBe(0);
    expect((await row(id)).status).toBe("queued");
    // ... or claim it: a runner for B finds nothing, and A's job is untouched.
    registerJob("test.private", async () => ({ done: true }));
    const result = await runJobs({
      budgetMs: 2000,
      only: [id],
      orgId: other.orgId,
      clock: clockAt(),
      database,
      limits,
    });
    expect(result.processed).toBe(0);
    expect((await row(id)).status).toBe("queued");
  });

  // AC2
  it("has row level security enabled and forced on jobs", async () => {
    const { rows } = await admin.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "select relrowsecurity, relforcerowsecurity from pg_class where relname = 'jobs'",
    );
    expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
});
