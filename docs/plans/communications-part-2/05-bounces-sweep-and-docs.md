---
type: ticket
id: communications-part-2-05
feature: communications-part-2
status: ready-for-agent
spec: docs/specs/communications-part-2.md
depends_on: [communications-part-2-01, communications-part-2-02, communications-part-2-03, communications-part-2-04]
acs: [AC13, AC14, AC16]
---

# 05 SES bounces, the isolation and audit sweep, demo and docs (closes TD92)

A hard bounce shows as "Bounced" in the delivery log instead of "Sent"; the whole part 2 passes
the isolation, audit and demo checks, and the docs describe it.

## Steps
- **Mail module:**
  - `MailMessage` gains optional `tags?: { org: string; delivery: string }` (ids only);
  - `createSesMailer` passes `ConfigurationSetName` (from `SES_CONFIGURATION_SET`) and
    `EmailTags` when the message has tags; the dispatcher and `sendAnnouncementEmails` set
    them; `sendMail` never does.
- **Route** `src/app/api/mail/events/route.ts` (POST only; thin) calling
  `src/server/communications/ses-events.ts`:
  - `verifySnsMessage(body, { fetchCert })`: SignatureVersion 1/2 string-to-sign per SNS docs,
    `crypto.createVerify`, certificate URL host `^sns\.[a-z0-9-]+\.amazonaws\.com$` over
    https with a `.pem` path, certificates cached in memory; injectable `fetchCert` for tests;
  - topic check against `SES_EVENTS_TOPIC_ARN`; 404 when unset, 413 over 256 KB, 400 for a
    non-SNS body, 403 on a failed check;
  - `SubscriptionConfirmation` → fetch `SubscribeURL` (same host rule);
  - `applySesEvent(event)`: `Bounce`/`Permanent` → `bounced`/`MAIL_BOUNCED`, `Complaint` →
    `bounced`/`MAIL_COMPLAINT`, inside `withTenant({ orgId: tags.org })`, updating only where
    `id = tags.delivery and provider_message_id = mail.messageId and status = 'sent'`; ids
    validated as uuids first; anything else → no change; always 200 after a valid signature;
  - log `mail.event` (org, type) only.
  Read `node_modules/next/dist/docs/` on route handlers first; Node runtime (never Edge).
- **Env:** `SES_CONFIGURATION_SET`, `SES_EVENTS_TOPIC_ARN` (both optional) in the part 2 block.
- **Demo** (`src/server/communications/demo.ts`, AC16): a "due soon" reminder (notification +
  `sent` delivery) on one of the demo resident's issued invoices, one reminder delivery
  `failed`/`MAIL_REJECTED`, one scheduled announcement a week ahead; idempotent through the
  dedup keys and a fixed idempotency key.
- **Sweep tests:**
  - `tests/db/communications-ses-events.test.ts` (AC13), with a test key pair and certificate;
  - `tests/db/isolation-and-audit.test.ts`: append the six new actions, the five new audit
    actions, RLS on `scheduled_announcements`, the `app_rw` column grants, foreign-id reads,
    job payload keys (AC14);
  - `tests/db/demo-communications.test.ts`: append the AC16 checks.
- **Docs** (this ticket only):
  - `ARCHITECTURE.md`: `communications` rows (dispatch, reminders, scheduled, SES events), the
    jobs row (daily jobs), "where do I change" rows (a reminder stage, a daily job);
  - README: features and the eight new config keys;
  - `GLOSSARY.md`: **Stage (reminder)**, **Scheduled announcement**, **Bounce**;
  - doc 01 §1.6: A150–A155 (spec Decisions 19);
  - doc 03: `scheduleAnnouncement` ✱, `cancelScheduledAnnouncement`,
    `listScheduledAnnouncements`, `reminderLog`, `listReminderFailures`,
    `retryReminderEmails`, `POST /api/mail/events`; `publishAnnouncement` no longer says
    "`publishAt` arrives with part 2";
  - doc 04: `scheduled_announcements`, the delivery index, error codes `NOT_DUE`,
    `ORG_CLOSED`, `MAIL_BOUNCED`, `MAIL_COMPLAINT`;
  - doc 09 §9.5: the env keys;
  - `docs/tech-debt.md`: remove KD90 and TD92 (commit in progress.md), narrow KD81, add TD150
    and TD151;
  - ADR-026 and ADR-027 text in this folder's progress.md for the coordinator to number.

## Notes
- **Files:** `src/server/mail/{message,ses}.ts` (+ `ses.test.ts` cases),
  `src/server/communications/{ses-events,dispatch,deliveries,demo}.ts`,
  `src/app/api/mail/events/route.ts`, `src/server/env.ts`, the three test files, the docs
  above.
- Never bypass RLS: the tags route the event to one tenant, and the three-way match makes a
  forged tag harmless.
- No new dependency (Node `crypto` and `fetch`). The SNS topic, configuration set and HTTPS
  subscription are deploy steps for the coordinator with the human's go-ahead; without them
  nothing breaks.
- Final report: every new env key with its default for `.env.example`, and the new table for
  the export registry check.
