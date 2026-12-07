# Retro inbox: billing track

## Entries

### R?: a builder cannot commit `src/server/env.test.ts` when it adds env keys
- **Problem:** the builder rules say new keys go into `env.ts` and `env.test.ts` but never into
  `.env.example` (a deny rule; the coordinator adds them at merge). The `.env.example` block in
  `env.test.ts` ("lists exactly the variables the code reads") then fails in the pre-commit
  snapshot whenever `env.test.ts` is staged, so the commit is refused.
- **What was done:** billing's new assertions live in `src/server/env-billing.test.ts` (no
  `.env.example` check, so it commits). The edits to `env.test.ts` (the `productionExtras`
  secret and the three new defaults) stay out of the commits; the coordinator applies them at
  merge together with the `.env.example` keys. Patch for `env.test.ts`:
  - `productionExtras` gains `JOB_RUNNER_SECRET: "test-only-job-runner-secret-0123456789abcdef"`;
  - the defaults `toEqual` gains `JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10,
    JOB_MAX_ATTEMPTS: 5` (billing-03 adds `BILLING_CHUNK_SIZE: 500`, billing-05
    `APPROVAL_THRESHOLD_PAISE: 2500000`).
- **Permanent fix (suggested):** let a builder add the keys to `.env.example` (names only, no
  values) through a narrower allow rule, or move the `.env.example` assertion to the full-suite
  gate only.

### R?: an unregistered job type must wait, not burn attempts
- **Problem:** a runner claiming every due job fails the jobs of types it has no handler for
  (a newer deploy's, or another test file's). Parallel test files and rolling deploys both hit it.
- **Permanent fix:** `runJobs` claims only the types registered in its own process; the route
  test mocks `jobs/handlers` so its runner (which walks every organisation) touches nothing else.

### R?: a new required production key breaks tests that build a production environment by hand
- **Problem:** making `JOB_RUNNER_SECRET` required when `APP_ENV=production` broke
  `src/server/files/storage.test.ts` ("refuses to start in production unless STORAGE_BACKEND=s3"),
  which assembles its own production environment. Only the full run found it; the quick gate and
  the staged tests of the ticket did not.
- **Permanent fix:** a test that builds a production environment should import one shared
  `productionEnv` fixture (the keys production needs) from `tests/support/`, so a new required key
  is added in one place. Until then, grep the tests for `APP_ENV: "production"` when adding a
  production-only requirement (done here: `env.test.ts`, `env-billing.test.ts`, `storage.test.ts`).

### R?: a handler that deferred itself was re-claimed at once
- **Problem:** the runner treated `done: false` as "more to do" and re-queued the job for the
  same instant, so a job that wanted to wait (the late fee of a read-only organisation) would
  have spun until the budget ran out.
- **Permanent fix:** a handler answers `{ done: false, runAfter }` to defer itself; the runner
  stores `run_after` (default: now). The late-fee test pins "a read-only organisation's job waits
  a day".

### R?: a test that reads inside a job handler must not use `withTenant`
- **Problem:** a test wrapped the cycle handler to read the run's committed progress and used the
  fixtures' `withTenant`; nesting is refused, the handler threw, and the job was retried instead of
  run, with a confusing "calls = 1".
- **Permanent fix:** read from inside a handler with a plain administrator `pg` client (committed
  rows only), as `tests/db/billing-chunks.test.ts` does.
