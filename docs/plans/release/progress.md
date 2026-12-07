# Progress: release

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session. AWS approvals (AC1) are recorded here: resource, shape, monthly
cost, date the human approved, date created.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | release-01 | Demo reset by rotation: `src/server/demo/` (`seedDemoAll`, `withDemoLock`, `resetDemo`), `POST /api/demo/reset`, `pnpm demo:reset`, `purgeRetiredDemo` (only a demo organisation under a retired slug; A104 unchanged for the live one), env `DEMO_RETIRED_KEEP_DAYS`, audit `demo.retired`, and the trigger Lambda's code `infra/lambda/jobs-trigger.ts` (not deployed: release-02). **Decisions:** a reset that finds the lock taken answers 200 with `orgId: null` (the scheduler's retry is harmless); "already reset today" is the retired slug of today or an organisation created today (property time, IST); retire and seed are separate steps, so a failed seed leaves the slug free for the next attempt. **Gotchas:** the payments seed picks its two residents by id, so invoice and payment counts differ by one or two between seeds: the test counts the other tables exactly (TD164). `pnpm demo:reset` was not run against the dev database (it is behind on migrations). |
