---
type: ticket
id: communications-part-2-01
feature: communications-part-2
status: ready-for-agent
spec: docs/specs/communications-part-2.md
depends_on: []
acs: [AC1, AC2, AC3]
---

# 01 Email through the outbox, with automatic retry (F13.2; closes KD90)

The tracer bullet: an announcement's email goes out through a job, without anyone keeping the
announcement page open, and a temporary provider failure is retried on its own with backoff.

## Steps
- **Refactor first, behaviour unchanged** (`src/server/communications/deliveries.ts`): pull the
  per-batch work of `sendAnnouncementEmails` into reusable pieces:
  - `prepareClaimed(tx, orgId, claimed, now)`: reads address, staff flag, active membership
    and `wantsEmailSql`; marks `REVOKED`/`OPTED_OUT` skips (attempt given back);
  - `renderDelivery(row, org, sources)`: builds the `MailMessage` per kind (announcement now;
    ticket 02 adds `dues_reminder`);
  - `recordOutcomes(tx, orgId, outcomes, now)`.
  Part 1's `tests/db/communications-email.test.ts` must pass untouched.
- **Claim with automatic retries:** `claimDeliveries` gains an option `retryable: { maxAttempts
  }` (off by default, so part 1's callers keep their behaviour). When on, it also claims
  `failed` rows with `error_code = 'MAIL_UNAVAILABLE'`, `attempts < maxAttempts` and
  `last_attempt_at + least(2^attempts, 60) minutes <= now`. Add a migration with a partial index
  `email_deliveries(org_id, last_attempt_at) WHERE status = 'failed'` (generated, renamed into
  the reserved range).
- **Job** `communications.email_dispatch` (`src/server/communications/dispatch.ts`,
  `handleEmailDispatch`), registered in `src/server/jobs/handlers.ts` (one line):
  1. effective subscription status (as `src/server/billing/latefee.ts` reads it):
     `read_only` → `{ done: false, runAfter: now + 24 h }`; `closed` → `queued` and retryable
     `failed` rows become `skipped`/`ORG_CLOSED`, `{ done: true }`;
  2. claim `MAIL_DISPATCH_BATCH` rows of the organisation (any source, `retryable` on);
  3. prepare, render, send paced at `MAIL_MAX_PER_SECOND` with the injected deliverer
     (`context.services`: add an optional `deliverMail` to `JobServices`, default
     `deliverMail`), record outcomes;
  4. return `{ done: false }` when claimable rows remain now, `{ done: false, runAfter }` with
     the earliest retry time when only waiting retries remain, else `{ done: true }`.
  Never throw for a mail failure. Demo organisation: `demo: true` on every message.
- **Enqueue** in the transactions that write or re-queue deliveries:
  - `publishAnnouncement`: dedup `email_dispatch:announcement:<id>` (after the deliveries);
  - `retryFailedEmails`: no dedup key, only when it re-queued at least one row.
- **Page:** the publish form redirects to `…/[id]` without `?send=1`; "Send queued emails"
  stays (it calls `sendAnnouncementEmails`, unchanged).
- **Catalogue words** (`src/lib/notifications.ts`): error labels `NOT_DUE`, `ORG_CLOSED`,
  `MAIL_BOUNCED`, `MAIL_COMPLAINT`; the `skipped` status label becomes "Skipped".
- **Env:** `MAIL_DISPATCH_BATCH` (30) in `src/server/env.ts` (append in a `// communications
  part 2` block) with its assertion in `src/server/env-comms2.test.ts` (R65); list the key in
  the final report for `.env.example`.
- **Tests** `tests/db/communications-dispatch.test.ts` (real Postgres, fake Clock, capture
  mailer, `runJobs` with `services`):
  - AC1: enqueue in the publish transaction (and a forced rollback leaves none), 70 rows in
    batches of 30 sent by the runner, concurrent `sendAnnouncementEmails` + runner send each
    once, an `invoice`-source row (inserted by the test) also sent, other organisation untouched,
    demo captured with a fake SES client, publish calls no mailer;
  - AC2: `MAIL_UNAVAILABLE` backoff at +1/+2 minutes, the attempts limit, `MAIL_REJECTED` not
    automatic but re-queued by `retryFailedEmails` with a job, a forced database error rolls
    the batch back;
  - AC3: read-only defers 24 h then sends after renewal, closed skips `ORG_CLOSED`, grace
    sends, revoked and opted-out skips.

## Notes
- **Files:** `src/server/communications/{deliveries,dispatch,announcements,index}.ts`,
  `src/server/jobs/handlers.ts` (one line), `src/server/jobs/registry.ts` (`JobServices`
  gains `deliverMail?`, append), `src/server/db/schema.ts` (append the index in a
  `// communications part 2` block), `drizzle/00xx_*`, `src/server/env.ts`,
  `src/lib/notifications.ts`, `src/app/o/[orgSlug]/announcements/new/**`.
- ADR-023: the handler runs in the job's transaction; send inside it, one batch per run. Never
  open a second `withTenant` or use `db()` inside the handler (pool deadlock, AGENTS.md).
- The dispatcher's claim is organisation-wide; `sendAnnouncementEmails` keeps its
  announcement-only claim.
- Bounced rows are never claimed (they are not `queued`, `sending` or `failed`).
- KD90's residual (at least once per batch on a crash between SES accept and commit) stays
  true; ticket 05 records it in A153 and closes KD90.
