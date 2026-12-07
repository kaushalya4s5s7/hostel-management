---
type: spec
feature: communications-part-2
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/communications-part-2/
adrs: [ADR-005, ADR-008, ADR-010, ADR-017, ADR-021, ADR-023, ADR-024]
requirements: [F13.1, F13.2, F13.3, N2, N4, N5, N6, N7, N13]
---

# Spec: Communications (part 2)

## Problem and why now
Part 1 (`docs/specs/communications.md`) shipped announcements, the inbox, the email delivery log
and preferences. It left four things to "after `billing` delivers the outbox and job runner", and
billing has now merged (`src/server/jobs/`, ADR-023):

- **Nobody reminds a resident that rent is due.** PRD FR-13 asks to "schedule dues reminders"
  and its acceptance criterion is "one scheduled reminder per intended event; delivery failure
  visible". Billing sends nothing of its own (KD81). The office phones people, or doesn't.
- **Announcement email waits for a person.** Queued email goes out only while a publisher keeps
  the announcement page open, and a failure is retried only when someone clicks "Retry" (KD90).
- **A warden can't post "water off tomorrow 10–2" tonight for 7 am.** There is no `publishAt`.
- **A hard bounce looks like a success.** The `bounced` status is reserved but never set (TD92,
  TD7).

It is fixed when:
- a resident with an issued invoice finds "A payment is due soon" in their inbox 3 days before
  the due date, "A payment is due today" on the day and "A payment is overdue" 3 days after,
  each exactly once, and gets the same by email unless they turned reminder email off;
- the reminders stop once the invoice has nothing left to pay;
- every queued email goes out without anyone keeping a page open, and a temporary provider
  outage is retried on its own, a bounded number of times;
- an accountant sees which reminder emails failed or bounced, and why;
- a warden schedules an announcement for a later time and can cancel it until then.

Words (GLOSSARY): a **reminder** is a scheduled dues notification for one invoice at one
**stage** (before, on or after the due date) **[added word, see Decisions]**. **Amount due** is
what one invoice still asks for (`amountDue`); **dues** is the resident's total and is not what a
reminder is about. A **job** is a row in `jobs` (the outbox). Never "nudge", "alert",
"message", "outstanding" (in code) or "cron".

## Scope
- **In:**
  - **Outbox dispatch of email deliveries** (closes KD90): a job type that claims queued
    deliveries with part 1's `claimDeliveries` and sends them; automatic retry of temporary
    failures with backoff, up to `MAIL_MAX_ATTEMPTS`.
  - **Daily jobs:** a small seam in the job runner that makes one job per organisation per day
    for a registered daily type (ADR-026 proposed, below).
  - **Scheduled dues reminders** (F13.2, F13 AC): a daily sweep per organisation that writes
    one in-app notification and one email delivery per invoice and stage, deduplicated; stopped
    when the amount due is 0 or the invoice is void.
  - **Consent for reminders** (F13.3): dues reminder email is optional (on by default); in-app
    stays essential.
  - **The reminder delivery log** for finance staff: a panel on the invoice page and a list of
    failed and bounced reminder emails, with a retry.
  - **Scheduled announcements** (F13.1 + `publishAt`): schedule, list, cancel; published by a
    job at the time.
  - **SES bounces and complaints** (closes TD92): an SNS endpoint that marks a delivery
    `bounced` (ADR-027 proposed, below).
  - Limits, audit, tenant isolation, read-only and closed organisations, the export registry
    entry, demo data.
- **Out (explicitly):**
  - An "invoice issued" notification (KD81 narrows to it; reminders cover "before due").
  - Closure, reopen and purge emails to members (KD101 stays with subscriptions: it is system
    mail and follows the emergency-mail job pattern).
  - Moving invitations, verification and reset codes onto the outbox: the person waits for
    them in the request and sees a failure at once. Emergency mail is already a job
    (`maintenance.emergency_mail`, billing-01 closed KD70).
  - Per-organisation or per-property reminder schedules and custom reminder text: one schedule
    from env (doc 05 §5.11 "configurable" = configurable by the operator of the platform).
  - Reminders to staff, guardians or anyone but the invoice's resident.
  - WhatsApp, SMS and push (TD10).
  - Editing a scheduled announcement (cancel and schedule again), and edit or withdraw of a
    published one (TD91).
  - Automatic opt-out on a complaint (SES's account-level suppression list handles repeat
    sends; see Decisions).

## Behaviour (what, not how)

### What a reminder is about before and after payments (feature 6)
- A reminder is about **one invoice's amount due**, read through billing's one function
  `amountDue(tx, ids)` (`src/server/billing/balance.ts`): total + live adjustments − payment
  allocations.
- **Today** (feature 6 not merged) `allocatedPaise` returns 0, so the amount due is the total
  plus adjustments: an invoice stops getting reminders only when it is void or a credit
  adjustment brings its amount due to 0 or less.
- **When feature 6 merges** it changes `allocatedPaise` and sets `partially_paid`/`paid`. This
  feature then stops reminders for paid invoices **with no change of its own**, because it reads
  only `amountDue` and the statuses `issued`/`partially_paid`. Feature 6's spec should carry one
  AC: "a fully allocated invoice gets no further reminder" (a cross-feature test that uses this
  feature's sweep).
- Communications imports billing's `amountDue` (read-only). Billing never imports
  communications, so there is no cycle and billing's files are not edited.

### Outbox dispatch of email deliveries (closes KD90)
- **Job type** `communications.email_dispatch`, payload `{}` (the organisation is the job's).
  Enqueued with `enqueue(tx, …)` in the transaction that writes deliveries:
  - `publishAnnouncement` (dedup key `email_dispatch:announcement:<id>`);
  - `retryFailedEmails` and `retryReminderEmails` (no dedup key: each retry gets its own job);
  - the reminder sweep (dedup key `email_dispatch:reminders:<sweepJobId>`);
  - the scheduled publish (dedup key `email_dispatch:announcement:<id>`).
  Several dispatch jobs of one organisation may exist; they share the work through `SKIP
  LOCKED`, so extra jobs cost one empty claim each.
- **The handler** (in the job's own transaction, ADR-023):
  1. reads the organisation's effective subscription status (as `handleLateFee` does):
     - `read_only` → sends nothing, returns `{ done: false, runAfter: now + 24 h }`; queued rows
       stay queued (part 1's rule: sending is a write);
     - `closed` → marks every `queued` delivery and every automatically retryable `failed` one
       `skipped` with `ORG_CLOSED`, returns `{ done: true }`;
  2. claims up to `MAIL_DISPATCH_BATCH` (30) deliveries of the organisation, any source:
     `queued`; `sending` with an expired lease; or **automatically retryable** `failed` (below);
  3. re-checks each row at send time (part 1's rules, plus one):
     - revoked membership → `skipped`/`REVOKED`;
     - preference off → `skipped`/`OPTED_OUT` (`wantsEmailSql`, urgent excepted);
     - **invoice source:** the invoice is void, not `issued`/`partially_paid`, or its amount due
       is 0 or less → `skipped`/`NOT_DUE` **[added]**;
     - a skip gives the attempt back (`attempts − 1`), as in part 1;
  4. renders each email from current rows (announcement: part 1's `announcementMail`;
     reminder: `duesReminderMail`), sends paced at `MAIL_MAX_PER_SECOND` with `deliverMail`, and
     marks each `sent` (provider message id) or `failed` (error code);
  5. returns `{ done: false }` (at once) when more claimable rows remain; `{ done: false,
     runAfter }` with the earliest automatic retry time when only waiting retries remain; else
     `{ done: true }`.
- **It never throws for a mail failure** (that is recorded on the delivery). A throw (database
  error) rolls back the whole batch, so the rows return to their previous state and the job is
  retried by the runner: a mail accepted by SES just before such a rollback can be sent again
  (at least once, ADR-023; recorded as the residual of KD90).
- **Part 1's request path stays:** `sendAnnouncementEmails` and the page's "Send queued emails"
  loop work unchanged and claim disjoint rows. The publish form no longer opens the page with
  `?send=1`; the button remains to hurry a large send.
- **Demo organisation:** always captured (ADR-021), as in part 1.
- No kick after publish: the publish request stays under 2 s (part 1 AC4). The runner (every
  5 minutes, KD80) or the page's button sends the email.

### Automatic retry with backoff
- **Retryable automatically:** `failed` with `MAIL_UNAVAILABLE` (network, throttling) and
  `attempts < MAIL_MAX_ATTEMPTS`, once `last_attempt_at + min(2^attempts, 60) minutes ≤ now`
  (the runner's own backoff, ADR-023). With 5 attempts: retries after 2, 4, 8 and 16 minutes.
- **Never retried automatically:** `MAIL_REJECTED` and `NO_ADDRESS` (the provider or the data
  says no; a person can still press "Retry", which re-queues it), `bounced`, `skipped`.
- At `MAIL_MAX_ATTEMPTS` a row stays `failed` and is labelled "Gave up after 5 attempts" (part 1).

### Daily jobs (ADR-026 proposed)
- `registerJob(type, handler, { daily: { hourUtc } })` marks a type as daily.
- On each **runner call** (`/api/jobs/run`, `pnpm jobs:run`; never a kick), for each
  organisation it visits, the runner first inserts that type's job for today, when the current
  UTC time is at or past `hourUtc`:
  - dedup key `<type>:<YYYY-MM-DD>` (UTC date), `run_after` = that date at `hourUtc`,
    payload `{ date }`;
  - `ON CONFLICT DO NOTHING`, in the claim transaction of that organisation.
- A day the runner never ran gets no job; the handler's catch-up window covers it.
- Organisations in every status get the job; the handler decides (below).

### Scheduled dues reminders (F13.2, F13 AC)
- **Job type** `communications.dues_reminders`, daily at `DUES_REMINDER_HOUR_UTC` (4, which is
  09:30 in India).
- **Stages:** `DUES_REMINDER_OFFSETS` (`-3,0,3`): days relative to the due date (doc 01 §1.4,
  grilling Q5). The stage key is the offset (`-3`, `0`, `3`).
- **Which invoice gets which reminder today.** For each invoice of the organisation:
  - kind `cycle`, `adhoc` or `deposit` (an `adjustment` is not payable on its own; it changes
    the amount due of the invoice it adjusts);
  - status `issued` or `partially_paid`;
  - amount due > 0 (`amountDue`);
  - **today** is the date in the invoice property's time zone (`propertyDate(now, tz)`);
  - the **current stage** is the largest offset `o` with `due_date + o ≤ today`; there is none
    before the first stage;
  - the current stage is sent only when `today − (due_date + o) ≤ DUES_REMINDER_CATCH_UP_DAYS`
    (2): a runner that was down for a day still sends, but an invoice that was overdue long
    before this feature deployed gets no burst of old reminders;
  - an earlier stage is never sent after a later one (only the current stage is considered).
- **Recipient:** the invoice's resident, when their record has a portal account (`user_id`
  set and an active `resident` membership in this organisation). Any resident status counts,
  `checked_out` included: a checked-out resident may still owe a final invoice and keeps portal
  access (F15.2). A resident without a portal account gets nothing (no inbox, no consented
  address), and the staff panel says so.
- **What is written**, set-based, in chunks of `DUES_REMINDER_CHUNK` (500) invoices, each chunk
  one transaction:
  - one `notifications` row: kind `dues_reminder`, dedup key `reminder:<invoiceId>:<offset>`
    (doc 05 §5.11), `body` null, link `/portal/invoices/<invoiceId>`, and a fixed title by the
    offset's sign:
    - negative: "A payment is due soon";
    - zero: "A payment is due today";
    - positive: "A payment is overdue";
  - one `email_deliveries` row: `source_type` `invoice`, `source_id` the invoice, kind
    `dues_reminder`, masked address, dedup key `reminder:<invoiceId>:<offset>:<userId>:email`,
    `queued`, or `skipped`/`OPTED_OUT` when the resident turned reminder email off;
  - one audit row `reminders.queued` per chunk that wrote anything: actor system, correlation
    id the job's id, `after` = `{date, notifications, deliveriesQueued, deliveriesSkipped}`
    (counts only);
  - after the last chunk, one dispatch job (dedup `email_dispatch:reminders:<sweepJobId>`).
- **Exactly once per intended event:** the intended event is (invoice, stage). The unique keys
  on notifications `(org_id, user_id, dedup_key)` and deliveries `(org_id, dedup_key)` absorb a
  second sweep, an overlapping runner, a retried chunk and a re-run job.
- **Chunks and time:** the handler pages invoices by id within the job's deadline and returns
  `{ done: false }` to continue; a later run skips what is already written (dedup).
- **Organisation status:**
  - `trialing`, `active`, `grace`: as above;
  - `read_only`: writes nothing that day and returns `{ done: true }`. A reminder is time-bound
    ("due today"), so a late one would be wrong; the next stage after renewal still goes.
  - `closed`: writes nothing.
- **The email** (`duesReminderMail`, mail kind `dues_reminder`):
  - subject "<organisation>: <the fixed title>";
  - body: the fixed sentence, the invoice number, the due date, the property name, a link to
    `/portal/invoices/<id>` and the footer on how to turn reminder email off;
  - **never the amount**, the resident's name, phone or address (F13.3, doc 05 §5.11: details
    after sign-in).

### Consent (F13.3)
**Catalogue** (`src/lib/notifications.ts`; part 1's table with part 2 decided):

| Kind | In-app | Email |
|---|---|---|
| `announcement` | essential | optional, default on |
| `announcement_urgent` | essential | essential |
| `ticket_update` | essential | not offered |
| `dues_reminder` | essential | **optional, default on** |

- `dues_reminder` loses its `part2` flag, so both preference pages list it ("Dues reminders:
  before, on and after a due date").
- **Mandatory (can't be turned off):** every in-app notification; urgent announcement email;
  system mail outside the catalogue (verification and reset codes, invitations, emergency
  ticket alerts).
- **Optional:** announcement email and dues reminder email. A resident who turns one off gets
  no such email from the next sweep or publish, and a delivery queued before the change is
  `skipped` at send time. The in-app notification is still written.
- `setNotificationPreference` is unchanged: `(dues_reminder, email, false)` is now accepted and
  audited; `(dues_reminder, in_app, false)` → `CANNOT_DISABLE_ESSENTIAL`.

### The reminder delivery log (finance staff)
Permissions reuse the matrix (no new row): reading is `ledger.view` at `all` (owner, admin,
accountant; the scope `listInvoices` applies), retrying is `billing.invoice` (write). A warden,
maintenance member or resident has neither.

- **Invoice page** (`/o/[orgSlug]/billing/invoices/[invoiceId]`): a "Reminders" panel:
  - one row per stage: the planned date, then "Sent in the app <time>" and the email status
    with reason label, attempts and masked address; for a stage that passed without a
    notification, "Not sent" with the reason that holds now ("No portal account", "Void",
    "Nothing left to pay") or none (a read-only day or a missed catch-up is not recorded);
    "Planned" for a future one;
  - computed from notifications, deliveries and the invoice; nothing new is stored.
- **Reminder failures** (`/o/[orgSlug]/billing/reminders`): failed and bounced reminder
  deliveries, newest attempt first, paged (`PAGE_SIZE`): invoice number (link), stage, masked
  address, reason label, attempts, last attempt; and counts by status for the last 30 days.
- **`retryReminderEmails({ invoiceId? })`** (`billing.invoice`): re-queues the invoice's (or,
  without an id, the organisation's in-scope) `failed` reminder deliveries with
  `attempts < MAX`, never `bounced`; enqueues one dispatch job; one audit row
  `reminders.emails_retried` with the count (every call, as part 1).
- Reason labels gain: `NOT_DUE` "Nothing left to pay", `ORG_CLOSED` "The organisation is
  closed", `MAIL_BOUNCED` "The address bounced", `MAIL_COMPLAINT` "The recipient marked it as
  spam". The `skipped` status label becomes "Skipped" (part 1 said "Skipped (opted out)", now
  wrong).

### Scheduled announcements (F13.1 with `publishAt`) **[added detail]**
- **`scheduleAnnouncement`** ✱ (`announcement.publish`): part 1's publish fields
  (properties, roles, title, body, urgent, `idempotencyKey`) plus `publishAt`, an instant at
  least 5 minutes and at most `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` (30) days ahead, else
  `VALIDATION_FAILED` on `publishAt`.
  - Validates like publish: property scope (`NOT_FOUND`), archived property
    (`VALIDATION_FAILED`). The audience is **not** fixed now: the preview shows today's counts
    and says "counted again when it is sent".
  - Writes one `scheduled_announcements` row (`scheduled`), one job
    `communications.publish_scheduled` (dedup `scheduled_announcement:<id>`, `run_after =
    publishAt`) and one audit row `announcement.scheduled` (property ids, roles, urgent,
    publish time; never title or body).
  - **Rate limit:** `ANNOUNCEMENTS_PER_DAY` counts announcements published in the last 24 hours
    **plus** scheduled ones not yet published or cancelled. The scheduled publish itself is
    never refused by the limit.
  - A retry with the same `idempotencyKey` returns the first row and writes nothing.
  - Nobody's inbox changes before `publishAt`.
- **The job** at `publishAt` (late by up to the runner's interval):
  - locks the row; if it is not `scheduled` → done, nothing written;
  - re-checks, in order, and on a refusal marks the row `failed` with the code and writes one
    audit row `announcement.schedule_failed`:
    - organisation `closed` → `ORG_CLOSED`; `read_only` → `ORG_READ_ONLY`;
    - the scheduler's membership is no longer active with `announcement.publish` and a scope
      covering every property → `PUBLISHER_NOT_ALLOWED`;
    - a property archived since → `PROPERTY_ARCHIVED`;
    - the audience is empty → `AUDIENCE_EMPTY`; above the maximum → `AUDIENCE_TOO_LARGE`;
  - otherwise publishes through **part 1's publish core** in this transaction: the announcement
    (publisher = the scheduler; `idempotency_key` = the scheduled row's id, so a re-run returns
    the same announcement), notifications, deliveries, the dispatch job and the audit row
    `announcement.published` (actor = the scheduler, correlation id = the job's id, `after`
    adds `scheduledAnnouncementId`); the row becomes `published` with `announcement_id`.
- **`cancelScheduledAnnouncement({ id })`** (`announcement.publish`, scoped like the viewer):
  `scheduled` → `cancelled`, one audit row `announcement.schedule_cancelled`. Cancelling a
  cancelled one is a no-op without an audit row. A `published` or `failed` one →
  `INVALID_TRANSITION` (409). The job then finds it not `scheduled` and writes nothing.
- **Pages:** the publish form gets "Send now / Send later" with a date and time field (the
  browser's time zone, named beside the field). `/o/[orgSlug]/announcements` gets a
  "Scheduled" list (`announcement.view`, same all-properties-in-scope rule as part 1): title,
  properties, roles, urgent, publish time, status (`scheduled`, `published` with a link,
  `cancelled`, `failed` with the reason label), and "Cancel" for publishers.
- **Immutable text:** the database lets `app_rw` update only `status`, `failure_code`,
  `announcement_id`, `cancelled_by_user_id`, `cancelled_at` and `updated_at` of a scheduled row,
  and never delete one. Title and body never change, except that purge (and only purge, flagged
  by `app.purging`) replaces them with 'Removed' (human decision 2026-12-07).

### SES bounces and complaints (ADR-027 proposed; closes TD92)
- **Sending:** with `SES_CONFIGURATION_SET` set, the SES mailer passes it and two message tags,
  `org` = organisation id and `delivery` = delivery id, for delivery-log mail only (system mail
  carries none). Tags hold ids only.
- **`POST /api/mail/events`** (route handler: HTTP is the contract, ADR-018):
  - **404** when `SES_EVENTS_TOPIC_ARN` is unset (development, test);
  - body over 256 KB → 413; not an SNS JSON document → 400;
  - **403**, nothing changed, unless the SNS signature verifies (SignatureVersion 1 or 2; the
    certificate URL is `https://sns.<region>.amazonaws.com/…pem`, fetched and cached) and
    `TopicArn` equals `SES_EVENTS_TOPIC_ARN`;
  - `SubscriptionConfirmation` for the configured topic → the route confirms by fetching its
    `SubscribeURL` (same host check) → 200;
  - `Notification` with an SES event:
    - `Bounce` with `bounceType = Permanent` → the delivery becomes `bounced`/`MAIL_BOUNCED`;
    - `Complaint` → `bounced`/`MAIL_COMPLAINT`;
    - any other event (`Delivery`, `Transient` bounce, `Send`, …) → 200, no change;
  - the delivery is found **inside `withTenant(tags.org)`** by `id = tags.delivery` **and**
    `provider_message_id = mail.messageId` **and** status `sent`. No match (an unknown id,
    another organisation's id, a forged tag) → 200 and no change. RLS is never bypassed.
  - Logged as `mail.event` with the event type and organisation id; never the address or
    diagnostic text. Not audited (delivery bookkeeping, as part 1).
- A `bounced` delivery is never retried, by the dispatcher or by a person.

### Audit
New `AUDIT_ACTIONS` (one row per write, in its transaction; ids and counts only):
- `reminders.queued` (system, per sweep chunk): date and counts;
- `reminders.emails_retried`: count;
- `announcement.scheduled`: property ids, roles, urgent, `publishAt`;
- `announcement.schedule_cancelled`: the scheduled id;
- `announcement.schedule_failed` (system): the failure code;
- `announcement.published` (existing) is also written by the scheduled publish.

Not audited (as part 1): delivery status changes by the dispatcher or a bounce event; the daily
job's creation.

## Acceptance criteria
- AC1: (outbox dispatch, KD90) Publishing an announcement to 70 email recipients writes, in its
  transaction, one `communications.email_dispatch` job with dedup key
  `email_dispatch:announcement:<id>`; a forced rollback leaves no job and no delivery. With
  `MAIL_DISPATCH_BATCH` = 30, `runJobs` (fake Clock, capture mailer) sends all 70 with no page
  call: every delivery `sent` with a provider message id, each captured email to one recipient.
  - Running `sendAnnouncementEmails` concurrently with the runner sends each delivery exactly
    once in total.
  - A reminder delivery (source `invoice`) and an announcement delivery of the same
    organisation are both sent by one dispatch job; another organisation's queued delivery is
    not touched by it.
  - A demo-organisation delivery is captured with `MAIL_BACKEND=ses` (fake SES never called).
  - The publish action calls no mailer and enqueues no kick; part 1's AC4 timing still holds.
- AC2: (retry, backoff, limits) With a mailer that fails one recipient with `MAIL_UNAVAILABLE`:
  - the run marks it `failed`, attempts 1, and the job ends `queued` with `run_after` =
    the attempt time + 2 minutes; the job itself is not counted as failed;
  - at + 1 minute (fake Clock) the dispatcher does not claim it; at + 2 minutes it does;
  - with a mailer that keeps failing, the row reaches `MAIL_MAX_ATTEMPTS` (5) after retries at
    +2, +4, +8 and +16 minutes, then stays `failed` and is never claimed again (labelled "Gave
    up");
  - a `MAIL_REJECTED` or `NO_ADDRESS` failure is never claimed automatically, but
    `retryFailedEmails` re-queues it and enqueues a dispatch job;
  - a database error inside the handler rolls back the batch: the rows are as before the run
    and the runner retries the job (ADR-023 backoff).
- AC3: (dispatch in read-only and closed organisations, skips) With queued deliveries:
  - in a `read_only` organisation the dispatcher sends nothing, the rows stay `queued`, and the
    job is queued again 24 hours later; after renewal (fake Clock past it) they are sent;
  - in a `closed` organisation every `queued` row and every `MAIL_UNAVAILABLE` `failed` row
    becomes `skipped`/`ORG_CLOSED`, nothing is sent and the job ends `succeeded`;
  - in a `grace` organisation sending is normal;
  - at send time a revoked recipient is `skipped`/`REVOKED`, an opted-out one
    `skipped`/`OPTED_OUT`, and both get their attempt back.
- AC4: (daily jobs) With a daily type registered at `hourUtc` 4 and two organisations:
  - a runner call at 03:59 UTC (fake Clock) creates no job; at 04:00 it creates exactly one per
    organisation with dedup key `<type>:<date>` and payload `{date}`, and runs it;
  - a second runner call the same day, and two concurrent runner calls, create no second job;
  - the next day at 04:00 a new job is created;
  - `kickJobs` never creates one;
  - organisation A's job runs inside A's tenant and its rows carry A's `org_id` only.
- AC5: (dues reminders, exactly one per intended event) Fixture in property P (time zone
  `Asia/Kolkata`) of organisation A, sweep at 04:00 UTC on day D (fake Clock), offsets
  `-3,0,3`, catch-up 2 days. Residents with portal accounts unless said otherwise. Invoices:
  1. cycle, due D+3 → "A payment is due soon";
  2. adhoc, due D → "A payment is due today";
  3. deposit, due D−3 → "A payment is overdue";
  4. cycle, due D+4 → nothing (before the first stage);
  5. cycle, due D−1 → nothing (stage 0 was D−1, sent then; the next stage is D+2);
  6. cycle, due D−10 (current stage +3 was D−7, more than 2 days ago) → nothing;
  7. void, due D → nothing; 8. an adjustment, due D → nothing;
  9. cycle, due D, with a credit adjustment bringing its amount due to 0 → nothing;
  10. cycle, due D, resident without a portal account → nothing;
  11. organisation B's invoice due D → nothing written in B by A's job.

  Then:
  - each of 1–3 has exactly one notification (kind `dues_reminder`, dedup key
    `reminder:<invoiceId>:<offset>`, the fixed title, link `/portal/invoices/<id>`, body null)
    and one delivery (`queued`, masked address only, dedup key
    `reminder:<invoiceId>:<offset>:<userId>:email`);
  - one `reminders.queued` audit row with the counts, and one dispatch job;
  - running the sweep again the same day, running two sweeps concurrently, and running the
    next day's sweep for invoice 2 (stage 0 already sent, stage 3 not reached) add nothing;
  - with `DUES_REMINDER_CHUNK` = 2 and a deadline that ends after one chunk, the job continues
    on the next run and the totals are the same;
  - a sweep missed on D and run on D+1 sends invoice 2's "due today" reminder (within the
    catch-up window) and on D+3 sends only stage +3, never stage 0 after stage +3;
  - no title, subject or captured email body contains the amount, the resident's name, phone
    or address; the email has the invoice number, due date and the portal link.
- AC6: (stopped once nothing is left to pay) For a reminder delivery already `queued`:
  - voiding the invoice, or a credit adjustment taking its amount due to 0, before the dispatch
    → the delivery is `skipped`/`NOT_DUE` with its attempt given back, and no mail is captured;
  - an invoice whose amount due is still above 0 is sent.

  The reminder reads payment state only through `amountDue` and the statuses `issued`/
  `partially_paid` (a unit test on the sweep's query builder pins both), so feature 6's
  allocations stop reminders without a change here.
- AC7: (consent) `dues_reminder` email is on by default and listed on both preference pages.
  - `setNotificationPreference(dues_reminder, email, false)` stores it with one
    `notification.preference_changed` audit row; the next sweep writes the in-app
    notification and a `skipped`/`OPTED_OUT` delivery, and no mail is captured;
  - a reminder delivery queued before the change is `skipped` at send time;
  - `(dues_reminder, in_app, false)` → `CANNOT_DISABLE_ESSENTIAL`, nothing stored;
  - the preference in organisation A doesn't change reminders in organisation B;
  - urgent announcement email is still sent to the opted-out user (part 1, unchanged).
- AC8: (reminders in read-only and closed organisations) With invoice 2 of AC5:
  - organisation `read_only` on D: the sweep writes no notification, delivery or audit row and
    the job ends `succeeded`; renewed before D+3, the D+3 sweep sends stage +3;
  - organisation `closed`: nothing is written;
  - organisation in `grace`: reminders go as normal.
- AC9: (reminder delivery log) For an invoice with a sent stage −3, a failed stage 0
  (`MAIL_REJECTED`) and a future stage +3:
  - the invoice panel shows the three stages with "Sent", "Failed: The email provider refused
    this message" with attempts and masked address, and "Planned"; an invoice of a resident
    without a portal account shows "No portal account" for passed stages;
  - `/o/<slug>/billing/reminders` lists the failure (invoice number, stage, masked address,
    reason, attempts, time), paged, and counts by status;
  - `retryReminderEmails({ invoiceId })` re-queues it, enqueues one dispatch job and writes one
    `reminders.emails_retried` audit row; the next run sends it; a `bounced` row and a row at
    `MAIL_MAX_ATTEMPTS` are not re-queued;
  - no page, log line or audit row holds a full address or a provider message.
- AC10: (permissions) Reminder log and retry:
  - owner, admin and accountant read the panel and the failures page; a scoped accountant sees
    only invoices of properties in their scope (another property's invoice → `NOT_FOUND`);
  - warden, maintenance and resident: the failures page → 404 and `listReminderFailures`,
    `reminderLog`, `retryReminderEmails` → `FORBIDDEN`;
  - in a `read_only` organisation the panel and the page work and `retryReminderEmails` →
    `ORG_READ_ONLY`;
  - a support operator under a grant: as `listInvoices` for support (no wider);
  - no permission is added and `authorize.test.ts` still matches doc 03 §3.5 cell by cell.
- AC11: (scheduling an announcement) A warden scoped to P1 schedules an announcement for P1
  residents at now + 1 day:
  - one `scheduled_announcements` row, one `communications.publish_scheduled` job (dedup
    `scheduled_announcement:<id>`, `run_after` = `publishAt`) and one
    `announcement.scheduled` audit row without title or body; nobody's inbox changes;
  - the same `idempotencyKey` again returns the same id and writes nothing;
  - `publishAt` in the past, under 5 minutes ahead, or beyond 30 days →
    `VALIDATION_FAILED` on `publishAt`; P2 (out of scope) or another organisation's property →
    `NOT_FOUND`; nothing written;
  - with `ANNOUNCEMENTS_PER_DAY` = 2, one published and one scheduled announcement make the
    next publish or schedule → `RATE_LIMITED`; cancelling the scheduled one frees the slot;
  - accountant, maintenance and resident → `FORBIDDEN`; `read_only` → `ORG_READ_ONLY`;
  - the Scheduled list follows the all-properties-in-scope rule; a list or cancel by the P2
    warden of a P1 + P2 schedule → absent / `NOT_FOUND`.
- AC12: (the scheduled publish) At `publishAt` (fake Clock), `runJobs`:
  - publishes exactly once: one announcement (publisher = the scheduler), one notification per
    recipient resolved **at that time** (a resident who checked in to P1 after scheduling is
    included), deliveries, a dispatch job and one `announcement.published` audit row with the
    job id as correlation id; the scheduled row is `published` with `announcement_id`;
  - running the job twice, or a second runner call, writes nothing more;
  - one minute before `publishAt` nothing is written;
  - cancelled before → the job writes nothing; cancelling after → `INVALID_TRANSITION`;
    cancelling twice → one audit row;
  - each refusal marks the row `failed` with its code and one `announcement.schedule_failed`
    audit row, and writes no announcement: scheduler revoked or rescoped away from P1
    (`PUBLISHER_NOT_ALLOWED`), P1 archived (`PROPERTY_ARCHIVED`), nobody left in the audience
    (`AUDIENCE_EMPTY`), organisation `read_only` (`ORG_READ_ONLY`) or `closed` (`ORG_CLOSED`).
- AC13: (SES bounces and complaints) With `SES_EVENTS_TOPIC_ARN` set and a test signing
  certificate injected:
  - unset topic → 404; a bad signature, a certificate URL off `sns.<region>.amazonaws.com`, or
    another `TopicArn` → 403 with nothing changed; over 256 KB → 413;
  - a signed `Permanent` bounce whose tags and `messageId` match a `sent` delivery → `bounced`/
    `MAIL_BOUNCED`; a complaint → `bounced`/`MAIL_COMPLAINT`; a `Transient` bounce or a
    `Delivery` event → no change; all 200;
  - tags naming organisation B with organisation A's delivery id and message id → 200 and no
    change in either organisation; an unknown delivery → 200;
  - a `bounced` row is not re-queued by `retryFailedEmails`, `retryReminderEmails` or the
    dispatcher; the part 1 summary counts it under "Bounced";
  - with `SES_CONFIGURATION_SET` set the fake SES client receives the configuration set and
    the tags `org`/`delivery` for delivery-log mail, and none for `sendMail` system mail;
  - a `SubscriptionConfirmation` for the topic fetches its `SubscribeURL` only on the SNS host;
  - no log line contains an address or diagnostic text.
- AC14: (isolation, audit, immutability) Isolation:
  - `scheduleAnnouncement`, `cancelScheduledAnnouncement`, `listScheduledAnnouncements`,
    `reminderLog`, `listReminderFailures` and `retryReminderEmails`, called with another
    organisation's ids → `NOT_FOUND`, nothing changed;
  - `scheduled_announcements` has RLS enabled and forced with `tenant_isolation`;
  - as `app_rw`: `DELETE` on it fails, and `UPDATE` of `title`, `body`, `property_ids`,
    `audience_roles`, `urgent` or `publish_at` fails;
  - job payloads of the three new types hold ids and dates only (a test reads them).

  Every audited write writes exactly one row with the documented action, and
  `tests/db/isolation-and-audit.test.ts` lists every new action and audit case.
- AC15: (export registry) `scheduled_announcements` has an entry in
  `src/server/communications/export.ts`: every column classified, `idempotency_key` omitted with
  its reason, `title` and `body` personal, purge `anonymise` (replacement "Removed"). The
  catalogue test `tests/db/export-registry.test.ts` passes, and an export of an organisation
  with a scheduled announcement includes `scheduled_announcements.csv`.
- AC16: (demo) After `pnpm db:seed-demo` the demo organisation has:
  - a "due soon" reminder unread in the demo resident's inbox, for one of their issued
    invoices, with a `sent` delivery;
  - one reminder delivery `failed` (`MAIL_REJECTED`) visible on `/billing/reminders`;
  - one scheduled announcement a week ahead in the Scheduled list.

  Seeding twice changes nothing, and the demo's mail is captured.

## Edge cases and failure modes
- **Double runs and retries:** daily job `(org, <type>:<date>)`; notification and delivery
  dedup keys per (invoice, stage); scheduled publish job dedup per scheduled id and the
  announcement's idempotency key = scheduled id; dispatch claims `SKIP LOCKED`; retries
  re-queue only `failed`.
- **Crash between SES accept and commit:** the batch rolls back and the lease or the job's
  retry sends again (at least once). Bounded by one batch (30); recorded as KD90's residual.
- **Runner down:** reminders within `DUES_REMINDER_CATCH_UP_DAYS` still go; older stages are
  skipped silently, never sent in a burst; queued email waits.
- **Due date changes:** an invoice's due date never changes after issue (invariant 3); a
  correction is an adjustment, which changes the amount due, not the schedule.
- **Invoice paid between sweep and send:** `NOT_DUE` at send; the in-app notification written
  earlier stays (it was true when written).
- **Resident gains a portal account after a stage:** they get the next stage only (no backfill).
- **Resident moves property or checks out:** reminders follow the invoice's property and
  resident; a checked-out resident with an active membership still gets them.
- **Large organisation:** 17,000 invoices on one due date → 34 chunks of 500 in one runner call
  for the in-app rows; email at `MAIL_MAX_PER_SECOND` is bounded by the runner's cadence
  (about 400 per 40 s call). A 17,000-email wave needs about 43 runner calls: under an hour at
  one call a minute, about 3.5 hours at one every 5 minutes (TD below).
- **Fairness:** a big organisation's dispatch can fill one runner call; the rotating start
  (ADR-023) moves the next call on. Emergency mail of another organisation waits at most one
  call.
- **Throttling:** two runners in parallel may exceed SES's rate; the throttle error is
  `MAIL_UNAVAILABLE` and retried with backoff.
- **Scheduled announcement and a revoked scheduler:** refused at publish
  (`PUBLISHER_NOT_ALLOWED`), visible in the Scheduled list; never published under a stale
  authority.
- **Time zones:** reminder days use the property's time zone; the daily job time is UTC;
  `publishAt` is an instant.
- **SNS:** duplicate deliveries of one event are harmless (the update requires status `sent`);
  SNS retries a non-2xx, so the route returns 200 for anything it chose to ignore.

## Non-functional
- **Speed:** a sweep chunk of 500 invoices under 1 s on the test database; the invoice panel
  and the failures page p95 under 300 ms; publish still under 2 s at 2,000 recipients.
- **Privacy (N6):** payloads ids only; no amount, name, phone or address in titles, subjects or
  logs; masked addresses only; SES tags carry ids only; bounce diagnostics never stored.
- **Limits (env module, README config table, doc 09 §9.5, new):**

  | Key | Default | Meaning |
  |---|---|---|
  | `MAIL_DISPATCH_BATCH` | `30` | Deliveries one dispatch run claims and sends (≈ 3 s at 10/s) |
  | `DUES_REMINDER_OFFSETS` | `-3,0,3` | Reminder stages, days relative to the due date (1–5 distinct integers in −30…30) |
  | `DUES_REMINDER_HOUR_UTC` | `4` | UTC hour from which the daily reminder job is created (09:30 IST) |
  | `DUES_REMINDER_CATCH_UP_DAYS` | `2` | How many days late a missed stage may still be sent |
  | `DUES_REMINDER_CHUNK` | `500` | Invoices per sweep transaction |
  | `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` | `30` | How far ahead an announcement may be scheduled |
  | `SES_CONFIGURATION_SET` | unset | SES configuration set for delivery-log mail (events to SNS) |
  | `SES_EVENTS_TOPIC_ARN` | unset | The SNS topic `/api/mail/events` accepts; unset → the route is 404 |

  Reused: `MAIL_MAX_PER_SECOND`, `MAIL_MAX_ATTEMPTS`, `ANNOUNCEMENTS_PER_DAY`,
  `ANNOUNCEMENT_MAX_RECIPIENTS`, `JOB_*`, `GRACE_DAYS`, `PAGE_SIZE`. The 5-minute minimum lead
  of `publishAt` is fixed in the schema.
- **UI (ADR-013):** `PageHeader`, `StatTile`, `EmptyState` ("No failed reminders", "Nothing
  scheduled"), the shared table, `src/components/ui` primitives; statuses as text with an icon;
  320 px and keyboard; no new dependency.
- **Observability:** log lines `mail.dispatch` (org, sent, failed, skipped, remaining),
  `reminders.sweep` (org, date, counts), `mail.event` (org, type); never addresses.

## Decisions taken (coordinator to confirm)
1. **Reminders by a daily sweep, not three jobs per invoice.** Set-based (17,000 invoices in
   34 transactions, not 51,000 jobs), covers invoices issued before deploy, and touches no
   billing file; the dedup keys still give one notification per intended event.
2. **A daily-jobs seam in the runner (ADR-026 proposed)** instead of a self-perpetuating chain:
   a chain needs bootstrapping in another module and breaks if one job dies. It also serves
   TD60, TD80, TD102 and TD103 later.
3. **Only the current stage, with a 2-day catch-up:** no bursts of stale reminders at deploy or
   after an outage, and never "due soon" after "overdue".
4. **Reminder email optional, default on; in-app essential** (doc 05 §5.11): the inbox is the
   record; email is a courtesy the resident may refuse.
5. **No amount in any reminder text**, only the invoice number and due date: doc 05 §5.11 and
   F13.3 (email is read on lock screens).
6. **Recipient = the invoice's resident with a portal account, any resident status.** No
   address may be used without the portal consent; a checked-out resident can still owe.
7. **Read-only organisation: reminders dropped for that day, dispatch deferred 24 h.** A late
   "due today" is wrong; queued announcement mail keeps part 1's "waits for renewal".
8. **Closed organisation: nothing written, queued email `skipped`/`ORG_CLOSED`.** The residents
   keep read access, but nobody operates the hostel any more.
9. **Automatic retry only for `MAIL_UNAVAILABLE`, backoff `min(2^n, 60)` minutes** (the
   runner's own formula); rejections need a person.
10. **One generic dispatch job type for every delivery source,** dedup per source event where
    there is one: several jobs per organisation are harmless with `SKIP LOCKED`, and no source
    can be stranded by a dedup key that already succeeded.
11. **Sending inside the job's transaction, one batch per run** (≈ 3 s): ADR-023's handler
    contract; a second connection per job would risk the pool deadlock AGENTS.md warns about.
12. **No kick after publish:** keeps publish under 2 s; the page button and the runner send.
13. **Scheduled announcements in their own table**, published by part 1's core at the time: the
    `announcements` table stays immutable; the audience is resolved at publish time (who lives
    there then); the scheduler's authority is re-checked.
14. **Pending scheduled announcements count toward `ANNOUNCEMENTS_PER_DAY`:** bounds what a
    compromised publisher can queue.
15. **Finance permissions for the reminder log** (`ledger.view` all to read, `billing.invoice`
    to retry): reminders concern invoices; no new matrix row.
16. **SES events via SNS with signature verification and id tags (ADR-027 proposed);** no auto
    opt-out on complaints (the SES account-level suppression list stops repeats; a consent
    change stays the user's own act).
17. **Out:** invoice-issued notification (KD81 narrowed), closure emails (KD101 stays),
    invitations on the outbox, per-org reminder schedules.
18. **Reserved slots (proposed, clear of payments-and-ledger):** migrations 0057–0061, debt
    TD150–TD159 / KD150–KD159, doc 01 §1.6 A150–A159, ADR placeholders as below.
19. **Register in doc 01 §1.6 (last ticket):** A150 reminder stages and catch-up; A151
    recipient and channels; A152 "stopped once paid" = amount due ≤ 0 or void, read through
    `amountDue`; A153 automatic retry policy; A154 scheduled announcements; A155 bounces.
20. **Debt (last ticket):** close KD90 (residual: at-least-once per batch, noted in A153) and
    TD92; narrow KD81 to "invoice issued"; new TD150 "email throughput bounded by runner
    cadence (trigger: a reminder wave not done by noon local; fix: 1-minute Scheduler or SQS)";
    TD151 "no edit of a scheduled announcement (cancel and re-create)".

### ADR-026 (proposed): Daily jobs in the runner (amends ADR-023)
- **Context:** reminders (and TD60, TD80, TD102, TD103) need work once a day per organisation.
  The runner only claims jobs someone enqueued; nothing enqueues "today" for every
  organisation, and a self-enqueuing chain needs a bootstrap in another module and breaks when
  a job dies.
- **Decision:** `registerJob(type, handler, { daily: { hourUtc } })`. On each runner call (not a
  kick), for each organisation visited, the runner inserts the type's job for the current UTC
  date once the hour has passed: dedup key `<type>:<YYYY-MM-DD>`, `run_after` at that hour,
  payload `{date}`, `ON CONFLICT DO NOTHING`, in that organisation's claim transaction. Missed
  days are not back-filled; the handler owns catch-up.
- **Alternatives:** per-event jobs at the source (51,000 rows a month for the largest
  organisation, edits in billing, back-fill for old invoices); a chain started at organisation
  creation (fragile); a global schedule table (a global table with organisation ids, the same
  objection as ADR-023's global queue).
- **Consequences:** one extra `INSERT … ON CONFLICT` per organisation per daily type per runner
  call (TD82's trigger unchanged); a daily job runs at the first runner call after its hour.

### ADR-027 (proposed): SES events through SNS, routed by id tags
- **Context:** a hard bounce shows as `sent` (TD92). SES publishes events to SNS through a
  configuration set. The route receiving them has no session and no organisation, and RLS
  must never be bypassed at runtime (ADR-005).
- **Decision:** delivery-log mail is sent with the configuration set and the message tags
  `org`/`delivery` (ids only). `POST /api/mail/events` verifies the SNS signature (certificate
  only from `sns.<region>.amazonaws.com`) and the topic ARN, then updates the delivery inside
  `withTenant(org)` only when the id, the provider message id and status `sent` all match.
  Permanent bounces and complaints set `bounced`; nothing else changes state.
- **Alternatives:** look the message id up across organisations (needs an RLS bypass or a
  global index of message ids); poll SES (no per-message API); SQS subscription and a worker
  (more infrastructure; the Stage 1 step behind the same handler).
- **Consequences:** deploy needs a configuration set with an SNS event destination, the HTTPS
  subscription to `/api/mail/events`, and both env keys (human go-ahead). Without them the
  feature degrades to part 1's behaviour (no `bounced`).
