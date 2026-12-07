---
type: ticket
id: communications-part-2-04
feature: communications-part-2
status: ready-for-agent
spec: docs/specs/communications-part-2.md
depends_on: [communications-part-2-01]
acs: [AC11, AC12, AC15]
---

# 04 Scheduled announcements (F13.1 with `publishAt`)

A warden writes tonight's "water off tomorrow 10–2" and it reaches every inbox at 7 am; until
then they can cancel it.

## Steps
- **Schema** (append to the `// communications part 2` block): `scheduled_announcements`:
  - `id`, `org_id`, `property_ids` (uuid[], non-empty), `audience_roles` (text[], ⊆ org roles,
    non-empty), `title` (1–120), `body` (1–5,000), `urgent`, `publish_at`;
  - `status` (check: `scheduled`, `published`, `cancelled`, `failed`), `failure_code?`,
    `announcement_id?` (composite FK with `org_id`);
  - `created_by_user_id`, `created_by_role`, `cancelled_by_user_id?`, `cancelled_at?`;
  - `idempotency_key` with `UNIQUE(org_id, idempotency_key)`; `created_at`, `updated_at`;
  - index `(org_id, status, publish_at)`.
  - Migrations (renamed into the reserved range): generated table; custom RLS: enable + force
    + `tenant_isolation`; `app_rw` without `DELETE`/`TRUNCATE`; `UPDATE` granted only on
    `status`, `failure_code`, `announcement_id`, `cancelled_by_user_id`, `cancelled_at`,
    `updated_at`.
- **Publish core:** extract from `publishAnnouncement` the part after authorisation
  (`publishInTx(tx, { orgId, publisher: {userId, role, scope}, input, now, requestId })`) so
  the job can call it with the scheduler as publisher. Part 1's tests must pass untouched.
- **Services** `src/server/communications/scheduled.ts`:
  - `scheduleAnnouncement` ✱ (`announcement.publish`): part 1's schema + `publishAt` (≥ now +
    5 min, ≤ now + `ANNOUNCEMENT_SCHEDULE_MAX_DAYS`), scope and archived checks, the daily
    limit counting published (24 h) + pending scheduled under the organisation's advisory lock
    (as publish), the row, the job `communications.publish_scheduled` (dedup
    `scheduled_announcement:<id>`, `run_after` = `publishAt`), audit `announcement.scheduled`;
    idempotent;
  - `cancelScheduledAnnouncement` (`announcement.publish`, viewer scope): `scheduled` →
    `cancelled` + audit; cancelled again → no-op; else `INVALID_TRANSITION`;
  - `listScheduledAnnouncements` (`announcement.view`, all-properties-in-scope rule), paged.
  - `previewAudience` is reused unchanged by the form.
- **Job** `handlePublishScheduled` (registered in `handlers.ts`): lock the row `FOR UPDATE`;
  not `scheduled` → done; refusals in the spec's order → `failed` + `failure_code` + audit
  `announcement.schedule_failed`; else `publishInTx` with idempotency key = the row id,
  `requestId` = job id, `after.scheduledAnnouncementId`; set `published` + `announcement_id`.
- **Pages:** the publish form gets "Send now / Send later" (date and time, the browser's time
  zone named beside the field; the confirm dialog says when); the announcements page gets a
  "Scheduled" list with status labels and "Cancel" (confirm dialog) for publishers.
- **Export registry:** an entry for `scheduled_announcements` in
  `src/server/communications/export.ts` (columns, `idempotency_key` omitted with reason,
  personal `title`/`body`, purge `anonymise` with "Removed").
- **Env:** `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` (30) in the part 2 block, asserted in
  `src/server/env-comms2.test.ts`.
- **Audit:** append `announcement.scheduled`, `announcement.schedule_cancelled`,
  `announcement.schedule_failed`.
- **Tests** `tests/db/communications-scheduled.test.ts` (fake Clock, `runJobs`):
  - AC11: the row, job and audit; idempotent retry; `publishAt` bounds; scope and foreign
    property; the shared daily limit and the freed slot after cancel; roles; read-only; the
    Scheduled list's scope rule;
  - AC12: exactly-once publish at the time with the audience resolved then; one minute early;
    cancel before and after; each refusal code;
  - AC15: `tests/db/export-registry.test.ts` passes, and an export includes
    `scheduled_announcements.csv`.

## Notes
- **Files:** `src/server/db/schema.ts` (append), `drizzle/00xx_*`, `drizzle/meta/*`,
  `src/server/communications/{announcements,scheduled,export,index}.ts`,
  `src/server/jobs/handlers.ts` (one line), `src/server/env.ts`,
  `src/server/audit/actions.ts`, `src/app/o/[orgSlug]/announcements/**`,
  `src/components/communications/**`, `tests/db/migrations.test.ts` (table list is
  alphabetical: insert in order).
- `announcements` stays immutable: nothing in part 1's table or its grants changes.
- Can run in parallel with ticket 02 (different files except `handlers.ts`, `env.ts`,
  `actions.ts`, `schema.ts`: append-only blocks).
- `publishAt` arrives as an ISO instant with offset; store UTC; show times in the viewer's
  browser zone with its name.
