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
