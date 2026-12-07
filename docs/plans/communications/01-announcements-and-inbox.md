---
type: ticket
id: communications-01
feature: communications
status: ready-for-agent
spec: docs/specs/communications.md
depends_on: []
acs: [AC1, AC2, AC3, AC4, AC5]
---

# 01 Publish an announcement and read it in the inbox (F13.1, F13.2 in-app)

The tracer bullet: an admin publishes an announcement to P1's wardens and residents, and each
of them finds it unread in their inbox, staff in the management app and residents in the
portal.

## Steps
- **Schema** (append a `// communications` block at the end of `schema.ts`):
  - `announcements`:
    - `org_id`, `title`, `body`, `urgent` (default false), `audience_roles` (text[], check ⊆
      org roles, non-empty);
    - `published_by_user_id`, `published_by_role`;
    - `staff_count`, `resident_count`, `recipient_count` (written once);
    - `idempotency_key` with `UNIQUE(org_id, idempotency_key)`;
    - `created_at`;
    - `UNIQUE(id, org_id)`;
    - index `(org_id, created_at DESC)`.
  - `announcement_properties`: `org_id`, `announcement_id`, `property_id`; PK
    `(announcement_id, property_id)`; composite FKs with `org_id` to both.
  - `notifications`:
    - `org_id`, `user_id`, `kind` (check: `announcement`, `announcement_urgent`,
      `ticket_update`, `dues_reminder`; the last is for part 2);
    - `title`, `body?`, `link?` (check: starts with `/`), `announcement_id?` (composite FK);
    - `read_at?`, `dedup_key`, `created_at`;
    - `UNIQUE(org_id, user_id, dedup_key)`;
    - index `(org_id, user_id, read_at, created_at DESC)` (doc 04 §4.3).
  - Migrations, renamed into the reserved range:
    - `0039_communications_announcements` (generated);
    - `0040_communications_rls` (custom): RLS enable + force + `tenant_isolation` on the three
      tables, `app_rw` without `UPDATE`/`DELETE`/`TRUNCATE` on `announcements` and
      `announcement_properties`, without `DELETE`/`TRUNCATE` on `notifications`, and
      `UPDATE (read_at)` only on `notifications`.
    - The journal `idx` and `tag` must match the new names (PARALLEL.md standing rules).
- **Permissions:** add `announcement.view` (read; owner, admin, warden) to `permissions.ts`
  (`PERMISSIONS`, `PERMISSION_MATRIX`, `PERMISSION_KIND`) **and** doc 03 §3.5 in the same
  commit. Don't add it to `SUPPORT_VIEW_PERMISSIONS`.
- **Service** `src/server/communications/`, with `index.ts` the only import for app code:
  - `audience.ts`:
    - `resolveAudience(tx, ctx, {propertyIds, roles})` returns a SQL fragment of distinct
      user ids;
    - the staff rule (active membership, role in roles, scope overlaps) and the resident rule
      (portal account, not `checked_out`, active stay's property else preferred property),
      exactly as the spec says;
    - `previewAudience` returns the staff, resident, total and "no portal account" counts.
  - `announcements.ts`:
    - `publishAnnouncement`, a Zod schema (title 1–120, body 1–5,000, roles non-empty and
      known, properties non-empty and distinct, `urgent`, `idempotencyKey`);
    - every property loaded through `src/server/inventory` with the caller's scope (else
      `NOT_FOUND`); an archived property gives `VALIDATION_FAILED`;
    - `AUDIENCE_EMPTY` and `AUDIENCE_TOO_LARGE`; `RATE_LIMITED` from a count of the last 24 h
      (Clock);
    - the announcement row, then one set-based `INSERT … SELECT` of the notifications
      (`ON CONFLICT DO NOTHING` on the dedup key);
    - audit `announcement.published`;
    - `listAnnouncements`, `getAnnouncement` (the viewer must hold every property of it, else
      `NOT_FOUND`; read counts).
  - `inbox.ts`: `listInbox` (page, unread filter), `unreadCount` (capped at 100),
    `getNotification` (marks read), `markNotificationsRead({ids} | {all})`.
- **Env:** `ANNOUNCEMENT_MAX_RECIPIENTS` (20000), `ANNOUNCEMENTS_PER_DAY` (20) in `env.ts`. The
  service takes a `limits` dep so tests can lower them.
- **Errors:** append `AUDIENCE_EMPTY` and `AUDIENCE_TOO_LARGE` (409) to `errors.ts`.
- **Audit:** append `announcement.published` to `AUDIT_ACTIONS`.
- **Pages** (on the app-redesign building blocks: `PageHeader`, `EmptyState`, `StatTile`, the
  table style, `ui/*`):
  - `/o/[orgSlug]/announcements`: the list, plus "New announcement" for `announcement.publish`;
  - `/announcements/new`: property checkboxes (scope), role checkboxes, title, body, urgent
    toggle (stored; email semantics come in 02/03), a live audience preview, a confirm dialog;
  - `/announcements/[announcementId]`: body, audience, recipients and read count;
  - `/o/[orgSlug]/inbox` and `/inbox/[notificationId]`;
  - `/portal/inbox` and `/portal/inbox/[notificationId]`;
  - `actions.ts` and `page-guard.ts`, as in `maintenance/`.
- **Nav:**
  - append "Announcements" (`announcement.view`) and "Inbox" (permission null) to `SECTIONS`,
    and "Inbox" to `PORTAL_NAV`, with new icon names in `nav-icon.tsx`;
  - show the unread count next to "Inbox" (management frame and portal nav, with text for
    screen readers, "3 unread"), read in the two layouts through `unreadCount`.
- **Tests:**
  - `tests/db/communications-announcements.test.ts`: AC1, AC2 (the full fixture), AC3, AC4
    (limits through deps, fake Clock, a 2,000-recipient timing case);
  - `tests/db/communications-inbox.test.ts`: AC5 (paging, unread filter, mark read by ids and
    all, foreign ids, two organisations, read-only organisation);
  - `src/server/identity/read-only.test.ts` (the new permission classified);
  - `authorize.test.ts` passes unchanged.

## Notes
- **Files:**
  - `src/server/db/schema.ts` (append);
  - `drizzle/0039_*.sql`, `drizzle/0040_*.sql`, `drizzle/meta/*`;
  - `src/server/identity/permissions.ts`, doc 03 §3.5 (one row);
  - `src/server/errors.ts`, `src/server/audit/actions.ts`, `src/server/env.ts` (append);
  - `src/server/communications/**`;
  - `src/app/o/[orgSlug]/announcements/**`, `src/app/o/[orgSlug]/inbox/**`,
    `src/app/portal/inbox/**`;
  - `src/app/o/[orgSlug]/layout.tsx`, `src/app/portal/layout.tsx` (the unread count);
  - `src/components/communications/**`;
  - `src/components/shell/nav-items.ts`, `nav-icon.tsx`, `management-frame.tsx`,
    `portal-nav.tsx` (a count badge);
  - `tests/db/communications-*.test.ts`.
- **Clash watch (`billing`, `subscriptions part 2`):** `schema.ts`, `errors.ts`,
  `actions.ts`, `env.ts`, `permissions.ts`, doc 03 and `nav-items.ts` are appended to by the
  other tracks too. Append only, in a `// communications` block. `billing` may also add a
  portal tab: `PORTAL_NAV` order is Home, Complaints, Inbox, Profile, plus theirs.
  `.env.example` is the coordinator's.
- **Isolation sweep:** `isolation-and-audit.test.ts` stays red on its two scan tests (new server
  action, new audit action) until ticket 05 adds the entries, as in maintenance-01.
- Read the scope through `SCOPE_COVERS`-style SQL (see `src/server/maintenance/assignees.ts`),
  on `tx` only. Never query `db()` inside `withTenant`.
- Notifications are inserted with raw SQL if the column grants exclude ORM-named columns
  (retro note in maintenance progress, `ticket_events`).
