---
type: ticket
id: communications-05
feature: communications
status: ready-for-agent
spec: docs/specs/communications.md
depends_on: [communications-02, communications-03, communications-04]
acs: [AC11, AC12, AC13]
---

# 05 Demo data, permissions and isolation sweep, docs

## Steps
- **Demo seed:** `seedDemoCommunications` (idempotent, demo organisation only, direct inserts
  under `withTenant` like `seedDemoMaintenance`, fixed idempotency and dedup keys), called by
  `scripts/seed-demo.ts`:
  - three announcements: to residents; urgent to every role; to staff;
  - notifications for the demo accounts, some read;
  - deliveries `sent` and `skipped`, plus one `failed` with `MAIL_REJECTED`;
  - the demo resident's announcement email off.

  Write no per-row audit (residents-05 decision; `demo.test.ts` counts `demo.seeded`).
- **Permissions sweep (AC11):**
  - accountant, maintenance and resident get 404 on the announcement pages and `FORBIDDEN` on
    the four announcement actions;
  - every role has an inbox and preferences;
  - a `read_only` organisation reads the list, detail and log, and gets `ORG_READ_ONLY` on
    publish, send and retry;
  - inbox and preferences still work there;
  - a support operator gets `FORBIDDEN`.
- **Isolation, audit and immutability sweep (AC12):**
  - every communications server action (staff and portal) goes into `SERVER_ACTIONS` with its
    cross-organisation case;
  - `announcement.published`, `announcement.emails_retried` and
    `notification.preference_changed` go into `AUDIT_CASES`;
  - the RLS catalogue covers the five tables;
  - as `app_rw`: no `DELETE` anywhere, no `UPDATE` of an announcement, no `UPDATE` of a
    notification column other than `read_at`.
- **Docs:**
  - ARCHITECTURE rows: `src/server/communications`, the pages, the portal inbox, "Where do I
    change… → send a notification / an announcement email";
  - README features and config rows (five keys);
  - doc 09 §9.5: the new keys, plus `MAIL_MAX_PER_SECOND` (now built);
  - doc 01 §1.6: A90–A97;
  - doc 03:
    - the actions table for communications (`publishAnnouncement` ✱ without `publishAt`,
      `previewAudience`, `sendAnnouncementEmails`, `retryFailedEmails`,
      `markNotificationsRead` ids or all, `setNotificationPreference`);
    - §3.5 already has the new row;
    - error codes `AUDIENCE_EMPTY`, `AUDIENCE_TOO_LARGE`, `CANNOT_DISABLE_ESSENTIAL`;
  - doc 04 §4.2.8: the `announcements`/`announcement_properties`, `notifications` and
    `email_deliveries` column deltas;
  - GLOSSARY: "Inbox", "Email delivery", "Notification preference", "Essential (notification)";
  - `docs/tech-debt.md`: KD90, TD90, TD91, TD92.
- **Tests:**
  - `tests/db/communications-permissions.test.ts` (AC11);
  - the sweep (AC12);
  - `tests/db/demo-communications.test.ts` (AC13: seeding twice changes nothing; the demo
    resident and warden inboxes have unread items; one failure is visible in the log).

## Notes
- **Files:**
  - `scripts/seed-demo.ts`, `src/server/communications/demo.ts`;
  - `tests/db/isolation-and-audit.test.ts` (append), `tests/db/communications-permissions.test.ts`,
    `tests/db/demo-communications.test.ts`;
  - `ARCHITECTURE.md`, `README.md`, `GLOSSARY.md`, `docs/tech-debt.md`;
  - `docs/design/01-requirements.md` §1.6, `docs/design/03-api-contract.md`,
    `docs/design/04-high-level-design.md` §4.2.8;
  - `docs/roadmap/09-implementation-plan.md` §9.5.
- **Clash watch:** `seed-demo.ts`, the sweep test, ARCHITECTURE, README, doc 03, doc 04,
  doc 09 and tech-debt are edited by the `billing` and `subscriptions part 2` last tickets
  too. Append own rows only.
- **For the coordinator:**
  - the five env keys for `.env.example` and the `env.test.ts` defaults list;
  - subscriptions part 2 (organisation export) should include the five new tables;
  - account closure should cover notifications and preferences.

  List them in the final report.
