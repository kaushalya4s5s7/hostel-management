---
type: ticket
id: communications-part-2-02
feature: communications-part-2
status: ready-for-agent
spec: docs/specs/communications-part-2.md
depends_on: [communications-part-2-01]
acs: [AC4, AC5, AC6, AC8]
---

# 02 Daily jobs and the dues reminder sweep (F13.2, F13 AC "one scheduled reminder per intended event")

A resident with an issued invoice gets "A payment is due soon / today / is overdue" in their
inbox and by email, exactly once per invoice and stage, and never once nothing is left to pay.

## Steps
- **Daily jobs seam** (ADR-026 proposed; `src/server/jobs/`):
  - `registerJob(type, handler, { onDead?, daily?: { hourUtc } })`; `dailyTypes()` in the
    registry;
  - `runJobs` gains `ensureDaily` (default true; `kickJobs` passes false): for each visited
    organisation, before its first claim and inside that claim's `withTenant`, insert each
    daily type's job for the clock's UTC date when the UTC hour ≥ `hourUtc` (dedup
    `<type>:<YYYY-MM-DD>`, `run_after` = that date at `hourUtc`, payload `{date}`,
    `ON CONFLICT DO NOTHING`).
  - Tests in `tests/db/jobs-daily.test.ts` (AC4): before/at the hour, twice the same day,
    two concurrent runner calls, next day, kicks create none, tenant of the rows.
- **Sweep job** `communications.dues_reminders` (`src/server/communications/reminders.ts`,
  `handleDuesReminders`), registered daily at `DUES_REMINDER_HOUR_UTC`:
  1. organisation status: `read_only` or `closed` → `{ done: true }`, nothing written;
  2. page invoices by id (keyset) in chunks of `DUES_REMINDER_CHUNK`, until the job's
     deadline: kind in (`cycle`, `adhoc`, `deposit`), status in (`issued`,
     `partially_paid`), joined to the property's time zone and the resident's portal user
     (`residents.user_id` with an active `resident` membership);
  3. compute in SQL the current stage per invoice (largest offset with `due_date + o <=
     today` in the property's time zone, within `DUES_REMINDER_CATCH_UP_DAYS`), then keep
     those with `amountDue > 0` (import `amountDue` from `src/server/billing/balance.ts`; never
     re-implement it);
  4. one set-based insert of notifications (kind `dues_reminder`, dedup
     `reminder:<invoiceId>:<offset>`, fixed title by sign, link `/portal/invoices/<id>`, body
     null) and one of deliveries (`source_type` `invoice`, masked address, dedup
     `reminder:<invoiceId>:<offset>:<userId>:email`, `queued` or `skipped`/`OPTED_OUT` through
     `wantsEmailSql`), both `ON CONFLICT DO NOTHING`;
  5. one `reminders.queued` audit row per chunk that wrote anything (actor null, `requestId` =
     job id, counts and date);
  6. when the deadline ends the walk early → `{ done: false }` (a rerun skips what is written);
     at the end → enqueue `communications.email_dispatch` (dedup
     `email_dispatch:reminders:<jobId>`) and `{ done: true }`.
  Keep the stage computation in a pure helper in `src/lib/reminders.ts`
  (`currentStage(dueDate, today, offsets, catchUpDays)`) with a unit test.
- **Dispatch at send time** (`dispatch.ts`, ticket 01): for `source_type = 'invoice'` re-read
  the invoice; void, not `issued`/`partially_paid`, or `amountDue <= 0` → `skipped`/`NOT_DUE`
  (attempt given back). Render with `duesReminderMail`.
- **Mail module** (append): kind `dues_reminder` in `MAIL_KINDS`; `duesReminderMail({
  organizationName, title, invoiceNumber, dueDate, propertyName, link })` in `templates.ts`:
  plain text and escaped HTML, the preferences footer; no amount, name, phone or address.
- **Env** (append to the part 2 block): `DUES_REMINDER_OFFSETS` (`-3,0,3`, parsed to 1–5
  distinct integers in −30…30), `DUES_REMINDER_HOUR_UTC` (4, 0–23),
  `DUES_REMINDER_CATCH_UP_DAYS` (2), `DUES_REMINDER_CHUNK` (500). Assertions in
  `src/server/env-comms2.test.ts`.
- **Audit:** append `reminders.queued`.
- **Tests** `tests/db/communications-reminders.test.ts` (fake Clock at 04:00 UTC, `runJobs`
  with limits):
  - AC5: the eleven-invoice fixture, run twice, two concurrent sweeps, next day, chunk 2 with
    a short deadline, catch-up on D+1 and D+3, text checks on captured mail;
  - AC6: void and credit-adjust between sweep and dispatch → `NOT_DUE`, a still-due invoice
    sent; a unit test pins that the sweep reads only `amountDue` and the two statuses;
  - AC8: read-only on D writes nothing (no audit row), renewal then D+3 sends stage +3; closed
    writes nothing; grace sends.

## Notes
- **Files:** `src/server/jobs/{registry,runner,index,handlers}.ts`,
  `src/server/communications/{reminders,dispatch,index}.ts`, `src/lib/reminders.ts` (+ test),
  `src/server/mail/{message,templates}.ts` (+ template test), `src/server/env.ts`,
  `src/server/audit/actions.ts`, `tests/db/jobs-daily.test.ts`,
  `tests/db/communications-reminders.test.ts`.
- `src/server/jobs/runner.ts` is billing's file: keep the change small (one helper called once
  per organisation) and keep `tests/db/jobs-*.test.ts` passing unchanged.
- Communications → billing (`amountDue`) is the only new import direction; billing must never
  import communications (`no-circular`).
- Feature 6 (payments) changes `allocatedPaise` and the paid statuses; nothing here changes
  then. Tell the coordinator so feature 6's spec carries "a fully allocated invoice gets no
  further reminder".
- No billing file is edited; the invoice's due date never changes (invariant 3).
- The 17,000-invoice case: chunks of 500 in one runner call; don't load all invoices in memory.
