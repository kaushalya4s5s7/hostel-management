# Progress: billing

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | billing-01 | `jobs` table (0031 generated, 0032 RLS), `src/server/jobs/` (`enqueue`, `registerJob`, `runJobs`, `kickJobs`, bearer check), `POST /api/jobs/run` (maxDuration 65), `pnpm jobs:run [--loop]`, four env keys. KD70 closed: `routeEmergency` enqueues one `maintenance.emergency_mail` job per recipient; callers `kickEmergencyMail` after commit. Decisions: the dedup key is `emergency:<ticketId>:<routing n>:<userId>` (the spec's key without `n` would drop the mail when a ticket is lowered and raised again, which the maintenance tests expect to route again); the runner leaves a job whose type has no handler in this process queued instead of burning attempts (deploy skew); success is recorded in the handler's own transaction. Gotcha: `env.test.ts` and `.env.example` — see retro inbox. |
