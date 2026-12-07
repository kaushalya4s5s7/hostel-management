---
type: ticket
id: release-01
feature: release
status: ready-for-agent
spec: docs/specs/release.md
depends_on: []
acs: [AC7]
---

# 01 Nightly demo reset by rotation, and the trigger Lambda's code

The code half of KD80 and TD23, testable on the local database before any AWS resource exists.

## Steps
- **Demo module** `src/server/demo/` (new; may depend on every module's `demo.ts`, nothing may
  depend on it; dependency-cruiser rule): `seedDemoAll(database)` (the sequence now in
  `scripts/seed-demo.ts`, which becomes a thin caller), `resetDemo(database, clock)`:
  - advisory lock; if the demo was seeded after today's 00:00 IST → no-op;
  - retire: slug `demo-hostels-retired-<YYYYMMDD>`, revoke its memberships, close its
    subscription, audit `demo.retired` (one transaction, `withTenant` of that organisation);
  - end every demo account's sessions; delete demo `captured_mail` older than now (TD16);
  - `seedDemoAll`; then purge retired demo organisations older than `DEMO_RETIRED_KEEP_DAYS`
    through `purgeOrganisation`'s internals (allowing a *retired* demo organisation, never the
    live one).
- **Route** `POST /api/demo/reset` (bearer `JOB_RUNNER_SECRET` with the jobs route's constant-time
  check; 404 without `DEMO_MODE=true` or a secret; 405 for other methods; `maxDuration` like the
  jobs route).
- **Script** `pnpm demo:reset` (same function, local).
- **Env:** `DEMO_RETIRED_KEEP_DAYS` (7, 1–90) in `env.ts`, `.env.example`, README table.
- **Lambda handler** `infra/lambda/jobs-trigger.ts` (no dependencies; input path allow-list;
  bearer from Secrets Manager via the SDK built into the runtime; JSON log with an embedded
  metric `Hostel/Jobs/Remaining`; throws on non-2xx), with a Vitest unit test using a fake
  fetch and secret reader.
- **Tests (first):** AC7 in `tests/db/demo-reset.test.ts` (fake clock; visitor changes gone; one
  rotation under two concurrent calls; refusals; purge of an old retired demo, never the live
  one; audit row).

## Notes
- `A104` stays for the live demo: change the purge guard only for organisations whose slug is a
  retired demo slug and `is_demo`.
- Shared files: `scripts/seed-demo.ts`, `src/server/platform/purge.ts` (guard), `env.ts`,
  `audit/actions.ts`, `.dependency-cruiser.cjs`, `vitest` include for `infra/lambda` if needed.
- `amplify.yml` keeps running the seed on deploy; nothing changes there.
