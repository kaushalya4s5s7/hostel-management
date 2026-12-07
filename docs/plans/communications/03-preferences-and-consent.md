---
type: ticket
id: communications-03
feature: communications
status: ready-for-agent
spec: docs/specs/communications.md
depends_on: [communications-02]
acs: [AC9]
---

# 03 Notification preferences, consent and urgent announcements (F13.3)

A user turns announcement emails off per organisation and stops getting them, but in-app
notices and urgent emails can't be turned off. Every change is audited as the consent record.

## Steps
- **Schema** (append to the `// communications` block): `notification_preferences`.
  - Columns: `org_id`, `user_id`, `kind`, `channel` (check: `in_app`, `email`), `enabled`,
    `updated_at`.
  - Constraint: `UNIQUE(user_id, org_id, kind, channel)`.
  - Migrations:
    - `0043_communications_preferences` (generated);
    - `0044_communications_preferences_rls` (custom): RLS enable + force + `tenant_isolation`;
      no `DELETE`/`TRUNCATE` for `app_rw`.
- **Catalogue** `src/lib/notifications.ts` (pure, used by the server and the pages):
  - the kinds, their labels, and per channel `essential | optional(default) | not offered`,
    exactly the spec's table;
  - `dues_reminder` is listed and marked "part 2", not shown on the pages yet.
- **Service** `src/server/communications/preferences.ts`:
  - `listPreferences(ctx)`: the catalogue merged with the stored rows.
  - `setNotificationPreference(ctx, {kind, channel, enabled})` (self):
    - an essential pair gives `CANNOT_DISABLE_ESSENTIAL`;
    - a pair that isn't offered gives `VALIDATION_FAILED`;
    - otherwise upsert and audit `notification.preference_changed` (before and after);
    - the same value is a no-op without an audit row;
    - it works in a read-only organisation (no write permission is involved).
  - `wantsEmail` SQL: plug it into ticket 02's seam for the publish-time insert, and into the
    send-time re-check (`skipped`/`OPTED_OUT`).
    - `announcement_urgent` ignores the preference.
    - It reads only this organisation's rows.
- **Urgent:** `publishAnnouncement` writes kind `announcement_urgent` for the notifications and
  deliveries when `urgent` is set. The form explains that urgent email reaches everyone, and the
  confirm dialog repeats it. The list and inbox show an "Urgent" label with an icon.
- **Errors, audit:** append `CANNOT_DISABLE_ESSENTIAL` (409) and
  `notification.preference_changed`.
- **Pages:**
  - `/o/[orgSlug]/inbox/preferences` and `/portal/inbox/preferences` (also linked from
    `/portal/profile`);
  - one row per offered kind with a switch per channel; essential ones are disabled with the
    reason in text;
  - a toast on save; the error shows next to the row.
- **Tests:** `tests/db/communications-preferences.test.ts`, covering AC9:
  - the default is on;
  - off → `skipped` at publish, and a queued row → `skipped` at send time;
  - the in-app and urgent refusals;
  - urgent overrides the opt-out;
  - per organisation;
  - the same value twice writes one audit row;
  - read-only still allowed.

## Notes
- **Files:**
  - `src/server/db/schema.ts` (append), `drizzle/0043_*.sql`, `drizzle/0044_*.sql`,
    `drizzle/meta/*`;
  - `src/lib/notifications.ts`;
  - `src/server/communications/**`;
  - `src/server/errors.ts`, `src/server/audit/actions.ts` (append);
  - `src/app/o/[orgSlug]/inbox/preferences/**`, `src/app/portal/inbox/preferences/**`,
    `src/app/portal/profile/page.tsx` (one link);
  - `src/components/communications/**`;
  - `tests/db/communications-preferences.test.ts`.
- **Demo accounts:** these are shared accounts. A12 refuses profile changes for them, but
  preferences are allowed here because the seed restores them (ticket 05) and nothing
  account-level changes. Mention this in progress.md.
- The system mail kinds (codes, invitations, `ticket_emergency`) are deliberately absent from
  the catalogue.
