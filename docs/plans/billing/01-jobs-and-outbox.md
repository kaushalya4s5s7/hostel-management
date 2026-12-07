---
type: ticket
id: billing-01
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: []
acs: [AC1, AC2, AC3]
---

# 01 Job runner and outbox, with emergency mail on it (ADR-010, ADR-B5, KD70)

The tracer for background work. Behaviour you can observe: an emergency ticket's alert mail
now goes through an outbox row written in the ticket's transaction, and is sent by a kick or
by `POST /api/jobs/run`. Every later ticket (cycle runs, late fees) and communications part 2
reuse this module unchanged.

## Steps
- **Schema** (migrations **0031** generated `jobs`, **0032** custom `billing_jobs_rls`):
  - columns: `jobs(id, org_id NOT NULL → organizations, type, payload jsonb, dedup_key,
    status queued|running|succeeded|failed|dead, attempts, max_attempts, run_after,
    locked_until, last_error, created_at, finished_at)`;
  - indexes: unique `(org_id, dedup_key) WHERE dedup_key IS NOT NULL`, and
    `jobs(org_id, status, run_after)`;
  - the type check is a format check (`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`), not a fixed
    list, so other features add types without a migration;
  - RLS enabled and forced with the pinned `tenant_isolation` policy (copy
    `drizzle/0002_tenant_isolation.sql`);
  - add `jobs` to the table list in `tests/db/migrations.test.ts`.
- **Module `src/server/jobs/`** (ADR-B5 layout):
  - `queue.ts`: `enqueue(tx, {orgId, type, payload, dedupKey?, runAfter?})`. It returns the
    job id; on a dedup conflict it returns the existing id (`ON CONFLICT DO NOTHING` + select).
    The payload is ids only (a type-level `JobPayload = Record<string, string | number |
    boolean | null>`).
  - `registry.ts`: `registerJob(type, handler)`, where a handler is `(tx, job, ctx: {clock,
    deadline}) => Promise<{ done: boolean }>`.
  - `handlers.ts`: registers the known types. This is the only file that imports feature
    handlers.
  - `runner.ts`: `runJobs({ budgetMs, only?: string[], clock?, database? })` → `{processed,
    remaining}`. It walks organisations from `organizations` (rotating start); per
    organisation it claims with `FOR UPDATE SKIP LOCKED`, leases `2 × JOB_BATCH_SECONDS`, runs
    the handler in its own `withTenant`, and records the outcome (backoff `min(2^attempts, 60)`
    minutes, `dead` after `max_attempts`). `last_error` is the error code or class name only.
    `remaining` counts due jobs left in the organisations it visited.
  - `index.ts`: the public surface (`enqueue`, `registerJob`, `runJobs`, `kickJobs(ids)` =
    `runJobs({only: ids, budgetMs: JOB_KICK_SECONDS})`; never throws to the caller).
- **Route** `src/app/api/jobs/run/route.ts`:
  - `POST` only; Bearer `JOB_RUNNER_SECRET` with `timingSafeEqual`;
  - 200 `{processed, remaining}`, 401 (`UNAUTHENTICATED` envelope), 404 when the secret is
    unset, 405 for other methods;
  - Node.js runtime; `maxDuration` from `JOB_BATCH_SECONDS + 15` if the segment config allows
    (read `node_modules/next/dist/docs/` on route segment config first);
  - `proxy.ts` must not redirect it (it doesn't today: check).
- **Env** (append, track block "billing"):
  - `JOB_RUNNER_SECRET` (optional; ≥ 32 characters when set; required when
    `APP_ENV=production`);
  - `JOB_BATCH_SECONDS` (40, 5–50);
  - `JOB_KICK_SECONDS` (10, 1–20);
  - `JOB_MAX_ATTEMPTS` (5, 1–20).
  - Not in `.env.example` (the coordinator adds it).
- **Script:** `scripts/run-jobs.ts` + `package.json` `"jobs:run"` (runs `runJobs` once as
  app_rw with the app's env; `--loop` repeats every 5 s until Ctrl-C).
- **KD70:**
  - `routeEmergency` enqueues one `maintenance.emergency_mail` job per distinct recipient
    (payload `{ticketId, userId}`, dedup `emergency:<ticketId>:<userId>`) inside its
    transaction, and returns the job ids instead of `PendingMail`;
  - the callers (`tickets.ts`, `workflow.ts`, their actions) `kickJobs(ids)` after commit;
  - the handler (`src/server/maintenance/emergency-job.ts`) loads the ticket and the
    recipient's email inside the tenant, renders `ticketEmergencyMail` and calls `sendMail`.
    `false` → throw, so it is retried;
  - the `emergency_routed` event stays as it is.
- **Tests:**
  - `tests/db/jobs.test.ts` (AC1): enqueue commit/rollback, dedup, due vs not due (fake clock),
    retry → dead, continuation, lease expiry, two concurrent `runJobs` on separate pool
    connections running a counting handler exactly once per job;
  - `tests/db/jobs-route.test.ts` (AC2): call the route handler's `POST` with
    `Request`s: right, wrong and missing secret, unset secret → 404, `GET` → 405;
  - RLS: B's `withTenant` can't see, insert for or update A's jobs;
  - `tests/db/maintenance-emergency.test.ts` (AC3): adapt to the outbox. It asserts the same
    recipients and one mail each after kick or run, plus the new failure-retry and rollback
    cases. The expectations must stay at least as strict, never looser.

## Notes
- **Shared files touched** (all appends in a `// billing` block): `src/server/db/schema.ts`,
  `drizzle/` (0031, 0032), `src/server/env.ts`, `package.json` (one script),
  `tests/db/migrations.test.ts`. `src/server/maintenance/emergency.ts`, `tickets.ts` and
  `workflow.ts` change (KD70; maintenance is merged and no parallel track touches it).
- **Don't** make `jobs` global or add it to an RLS exception: ADR-B5 keeps it a tenant table.
- **Docs:** close KD70 in `docs/tech-debt.md` (pointing to this ticket) and append a line to
  ADR-010 that ADR-B5 refines it. ARCHITECTURE rows come in ticket 07.
- `VITEST_MAX_WORKERS=2`; the concurrency test needs its own small pool (see
  allocation-02's note).
