# Progress: communications-part-2

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

Reserved slots (proposed in the spec, Decisions 18; the coordinator confirms in
docs/plans/PARALLEL.md):
- migrations 0057–0061;
- debt TD150–TD159 / KD150–KD159;
- doc 01 §1.6 A150–A159;
- ADR placeholders `ADR-026` (daily jobs) and `ADR-027` (SES events).

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | 01 | Outbox email dispatch: `communications.email_dispatch` job (`dispatch.ts`) sends any source's queued mail, `MAIL_DISPATCH_BATCH`, automatic retry of `MAIL_UNAVAILABLE` (`claimDeliveries` `retryable`, backoff `min(2^attempts,60)` min after the last attempt, so attempts fall at 0, 2, 6, 14, 30 min), read-only defers 24 h, closed skips `ORG_CLOSED`. `deliveries.ts` split into `prepareClaimed`/`renderDelivery`/`recordOutcomes`/`skipDeliveries`; publish and `retryFailedEmails` enqueue the job; the form no longer opens `?send=1`; migration 0057 (partial index on failed rows). Gotchas: `enqueue` reads `env()` unless `maxAttempts` is passed, so communications passes `jobMaxAttempts(deps)` (part 1's tests have no env); a test must give the runner and the services one clock, because a lease taken on the real clock looks expired to a fake clock weeks ahead; `JobServices.deliverMail` is new (the old `deliver` returns a boolean for emergency mail). `.env.example` needs `MAIL_DISPATCH_BATCH=` (coordinator). |
| 2026-12-07 | 02 | Daily jobs seam (ADR-026: `registerJob(..., { daily: { hourUtc } })`, `jobs/daily.ts`, `runJobs` makes today's job per organisation before its first claim; default on for the scheduler's call, off for a kick or any call that names jobs with `only`) and the dues reminder sweep (`reminders.ts`, `src/lib/reminders.ts`, `duesReminderMail`, audit `reminders.queued`, env keys `DUES_REMINDER_*`). The sweep keeps its place in the job's payload (`afterId`) between runs; each continuation run enqueues its own dispatch job (dedup `email_dispatch:reminders:<jobId>[:<afterId>]`), and none when nothing was queued. Dispatch re-reads the invoice (`NOT_DUE`). Decisions and gotchas: (1) the spec's fixture says invoice 5 (due D-1) gets nothing on D, but its rule (current stage 0, one day old, catch-up 2) sends "due today" when no sweep ran on D-1; the code follows the rule and the dedup key absorbs it when D-1 did run, so the test expects four reminders (1, 2, 3, 5). (2) The daily hour is read lazily from the limits (`registerJob` needs no env); a process without configuration skips daily types, so existing tests are unaffected. (3) `tests/db/isolation-and-audit.test.ts` got the `reminders.queued` case now (the catalogue test fails otherwise); ticket 05 appends the rest. (4) `src/server/env.test.ts` (documented defaults, `.env.example` keys) fails until the coordinator adds the new keys (R65). |
