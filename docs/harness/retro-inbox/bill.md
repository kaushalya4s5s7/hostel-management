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
