---
type: ticket
id: communications-02
feature: communications
status: ready-for-agent
spec: docs/specs/communications.md
depends_on: [communications-01]
acs: [AC6, AC7, AC8]
---

# 02 Email channel and the delivery log (F13.2, F13 AC "delivery failure visible")

Publishing queues one email per recipient in the same transaction. The detail page sends them in
small batches, and every failure shows in the announcement's delivery log with a retry.

## Steps
- **Schema** (append to the `// communications` block): `email_deliveries`.
  - Columns:
    - `org_id`, `source_type` (check: `announcement`, `invoice`; the second is for part 2),
      `source_id`;
    - `user_id`, `to_masked`, `kind` (`MailKind`; check: `announcement`,
      `announcement_urgent`, `dues_reminder`);
    - `status` (check: `queued`, `sending`, `sent`, `failed`, `skipped`, `bounced`);
    - `attempts` (default 0), `locked_until?`, `last_attempt_at?`, `sent_at?`;
    - `provider_message_id?`, `error_code?`;
    - `dedup_key`, `created_at`, `updated_at`.
  - Constraints and indexes:
    - `UNIQUE(org_id, dedup_key)`;
    - index `(org_id, source_type, source_id, status)`;
    - a partial index `(status, locked_until) WHERE status IN ('queued','sending')` for part 2's
      runner.
  - Migrations:
    - `0041_communications_email_deliveries` (generated);
    - `0042_communications_deliveries_rls` (custom): RLS enable + force + `tenant_isolation`;
      no `DELETE`/`TRUNCATE` for `app_rw`.
- **Mail module** (append, keep `sendMail()` as it is):
  - `MAIL_KINDS` gains `announcement` and `announcement_urgent`;
  - `announcementMail({organizationName, title, body, link, urgent})` in `templates.ts`:
    escaped HTML, plain text, the preferences footer or the urgent explanation;
  - `Mailer.send` may return the provider message id (SES `MessageId`; capture returns its row
    id);
  - a new `deliverMail(message)` returns `{ ok: true, providerMessageId } | { ok: false,
    errorCode }`:
    - `MAIL_REJECTED` for SES 4xx rejections such as `MessageRejected`;
    - `MAIL_UNAVAILABLE` for anything else;
    - it never throws, and logs `mail.send_failed` without the address, like `sendMail`;
  - demo mail is always captured.
- **Service** `src/server/communications/deliveries.ts`:
  - `queueAnnouncementEmails(tx, …)`: one set-based insert from the audience. It writes
    `queued`, or `skipped`/`OPTED_OUT` through a `wantsEmail` seam (always true here; ticket 03
    plugs preferences in). The address is masked from `user.email` (`r•••@domain`). It is
    called from `publishAnnouncement`.
  - `claimDeliveries(tx, {orgId, sourceType, sourceId?, limit, now})`: `FOR UPDATE SKIP
    LOCKED` on `queued`, or `sending` with an expired lease, setting `sending`, `attempts + 1`
    and `locked_until = now + 60 s`. It is written to be reused by part 2's outbox job.
  - `sendAnnouncementEmails(ctx, announcementId)` (`announcement.publish`, viewer scope as in
    01):
    1. claim in one transaction;
    2. read the addresses and content;
    3. commit;
    4. send paced at `MAIL_MAX_PER_SECOND`;
    5. mark each row `sent` or `failed` in a second transaction;
    6. return `{sent, failed, remaining}`.

    At send time a revoked recipient is `skipped`/`REVOKED`.
  - `retryFailedEmails(ctx, announcementId)`: `failed` rows with `attempts < MAIL_MAX_ATTEMPTS`
    go back to `queued`; audit `announcement.emails_retried` (count) once per call.
  - `deliverySummary` and `listFailures` (paged) for the detail page.
- **Env:** `ANNOUNCEMENT_EMAIL_BATCH` (30), `MAIL_MAX_PER_SECOND` (10), `MAIL_MAX_ATTEMPTS` (5).
- **Audit:** append `announcement.emails_retried`.
- **Pages:**
  - the detail page gains the Email panel: `StatTile`s per status;
  - the failure table (masked address, reason label, attempts, last attempt);
  - "Send queued emails": a client component that loops `sendAnnouncementEmails` while
    `remaining > 0`, with progress text in an `aria-live` region; it stops on error or when
    the user leaves;
  - "Retry failed emails";
  - the publish form redirects to `…/[id]?send=1`, which starts the loop;
  - the list shows an email-failures column.
- **Tests:**
  - `tests/db/communications-email.test.ts`:
    - AC6: queued in the transaction, masked only, a forced rollback leaves nothing and
      captures nothing, publish calls no mailer;
    - AC7: batches 30/30/10, two concurrent sends give each row once, lease expiry with a fake
      Clock, email content, demo captured with a fake SES client;
    - AC8: a throwing mailer for one recipient, the failure listed, retry, the attempts limit,
      no address in the captured log lines;
  - `src/server/mail/*.test.ts` for `deliverMail` and the template (escaping, no other
    address).

## Notes
- **Files:**
  - `src/server/db/schema.ts` (append), `drizzle/0041_*.sql`, `drizzle/0042_*.sql`,
    `drizzle/meta/*`;
  - `src/server/mail/message.ts`, `templates.ts`, `index.ts`, `ses.ts`, `capture.ts`;
  - `src/server/env.ts`, `src/server/audit/actions.ts` (append);
  - `src/server/communications/**`, `src/app/o/[orgSlug]/announcements/**`,
    `src/components/communications/**`;
  - `tests/db/communications-email.test.ts`.
- **Clash watch (`billing`):**
  - billing ticket 01 builds `jobs` and the runner, and may add mail kinds and templates
    (append only) and `MAIL_MAX_PER_SECOND`. If it is already in `env.ts` at merge, keep one
    definition.
  - Changing `Mailer.send`'s return type to `Promise<string | void>` is backward compatible.
    Tell the coordinator in progress.md.
- Never call a mailer inside `withTenant`: the transaction must commit first (invariant 9).
- Never store or log the provider's error message (it can quote the address); map it to a code.
- KD90 records the request-driven drain. Don't build a runner here (billing owns it).
