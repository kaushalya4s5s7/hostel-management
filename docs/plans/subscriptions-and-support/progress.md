# Progress: subscriptions-and-support

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec (part 1) drafted from PRD FR-17 (doc 01 F17.1–F17.3); export and closure are part 2; 5 tickets; track B of docs/plans/PARALLEL.md; awaiting human approval |
| 2026-12-07 | — | Spec approved by the human (wave 3, parallel); built by one Sonnet builder per docs/plans/PARALLEL.md |
| 2026-12-07 | 01 | Plans seeded (migration 0018, custom: seed + backfill + RLS), `subscriptions` (one per org, stored status trialing/active/read_only/closed; grace is computed), pure `effectiveStatus` in `src/server/subscriptions/status.ts`, trial at sign-up (`trialDays` injected by the action, default 14), demo seeded active on Business, Plan & usage page, new permission `support.open` (owner/admin) with its doc 03 row; env TRIAL_DAYS/GRACE_DAYS/SUPPORT_ACCESS_MAX_HOURS. Adapted: `tests/db/migrations.test.ts` table list, `tests/support/rls-catalogue.ts` (own-row policy on subscriptions, for getCtx), `src/server/env.test.ts` defaults; `auth` exported from `tests/support/inventory.ts` |
| 2026-12-07 | 02 | `assertQuota` (`src/server/subscriptions/quota.ts`) locks the subscription row FOR UPDATE, counts inside the tx, throws PLAN_LIMIT_PROPERTIES / PLAN_LIMIT_BEDS (403); called last in createProperty, createRoom, addBeds; form errors link to the Plan page (`src/lib/plan-limit.ts`). Tests (AC3, incl. 4 concurrent addBeds) in `tests/db/quota.test.ts`. Existing tests that exceed Professional now `setPlan(org, "business")`; the 1,000-bed board test creates 740 beds by service and inserts the last 260 directly, since no seeded plan holds 1,000 |
