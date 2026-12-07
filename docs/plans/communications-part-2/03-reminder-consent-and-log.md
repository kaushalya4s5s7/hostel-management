---
type: ticket
id: communications-part-2-03
feature: communications-part-2
status: ready-for-agent
spec: docs/specs/communications-part-2.md
depends_on: [communications-part-2-02]
acs: [AC7, AC9, AC10]
---

# 03 Reminder consent and the reminder delivery log (F13.3, F13 AC "delivery failure visible")

A resident can turn reminder email off (never the in-app reminder), and an accountant sees on
the invoice and on one page which reminder emails failed or bounced, and retries them.

## Steps
- **Catalogue** (`src/lib/notifications.ts`): `dues_reminder` email `optional`, drop its `part2`
  flag (so `PREFERENCE_KINDS` lists it), description "Before, on and after a due date". The
  preference pages (`/o/[orgSlug]/inbox/preferences`, `/portal/inbox/preferences`) need no
  code change beyond the catalogue; check both render the row.
- **Service** `src/server/communications/reminder-log.ts`:
  - `reminderLog(ctx, { invoiceId })` (`ledger.view` at `all`, the invoice in the caller's
    property scope as `getInvoice` decides, else `NOT_FOUND`): one row per configured stage with
    planned date, notification time, delivery status, reason code, attempts, masked address;
    for a passed stage without rows, "Not sent" with the reason that holds now (no portal
    account, void, nothing left to pay) or none (a read-only day is not recorded);
  - `listReminderFailures(ctx, { page })` (`ledger.view` all, scoped): `failed` and `bounced`
    deliveries with `source_type = 'invoice'`, joined to the invoice number, newest attempt
    first, paged; plus counts by status for the last 30 days;
  - `retryReminderEmails(ctx, { invoiceId? })` (`billing.invoice`): re-queue `failed` rows
    under `MAIL_MAX_ATTEMPTS` (never `bounced`), scoped; enqueue one
    `communications.email_dispatch` when at least one row moved; one audit row
    `reminders.emails_retried` with the count on every call.
- **Pages:**
  - the staff invoice page `src/app/o/[orgSlug]/billing/invoices/[invoiceId]/page.tsx` gains a
    "Reminders" panel (a component in `src/components/communications/`), shown only with
    `ledger.view` all; "Retry failed reminder emails" for `billing.invoice`;
  - `src/app/o/[orgSlug]/billing/reminders/page.tsx`: `StatTile`s, the failure table, paging,
    "Retry all failed"; 404 (`forbidden()`, ADR-022) without `ledger.view` all;
  - a link from the billing page; no new top-level nav item.
- **Audit:** append `reminders.emails_retried`.
- **Tests:**
  - `tests/db/communications-reminder-consent.test.ts` (AC7): default on; opt-out then sweep
    → in-app written, delivery `OPTED_OUT`, nothing captured; queued then opt-out → skipped
    at send; in-app off → `CANNOT_DISABLE_ESSENTIAL`; per-organisation; urgent unchanged;
  - `tests/db/communications-reminder-log.test.ts` (AC9, AC10): the three-stage invoice, the
    failures page data, retry (job + audit, `bounced` and gave-up rows left alone), no full
    address anywhere; every role × the three services; scoped accountant; read-only;
    support operator as `listInvoices`.

## Notes
- **Files:** `src/lib/notifications.ts`, `src/server/communications/{reminder-log,index}.ts`,
  `src/server/audit/actions.ts`, `src/app/o/[orgSlug]/billing/invoices/[invoiceId]/page.tsx`
  (one panel), `src/app/o/[orgSlug]/billing/reminders/**`,
  `src/components/communications/**`, the two test files.
- No permission is added: reading is `ledger.view` at `all` (a resident's `own` grant must not
  reach these staff reads), retrying is `billing.invoice` (write, so read-only refuses it).
- The billing page edit is one import and one panel; billing's services are not changed.
- UI: text labels with icons, 320 px, keyboard, `aria-live` for the retry result.
