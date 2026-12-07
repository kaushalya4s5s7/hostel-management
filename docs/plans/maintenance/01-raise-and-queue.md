---
type: ticket
id: maintenance-01
feature: maintenance
status: ready-for-agent
spec: docs/specs/maintenance.md
depends_on: []
acs: [AC1, AC3]
---

# 01 Raise a ticket and work the queue (F12.1, staff)

The tracer bullet: a warden raises a ticket against a room and finds it in the Maintenance
queue, with its detail page and timeline.

## Steps
- **Schema** (append a `maintenance` block at the end of `schema.ts`):
  - `tickets` (doc 04 §4.2.8):
    - `property_id`, `room_id?`, `bed_id?`, each with a composite foreign key with `org_id`;
    - `resident_id?` (composite FK), `raised_by_user_id`, `raised_by_role`;
    - `category`, `priority`, `status`, `title`, `description`, `location_note`;
    - `assignee_membership_id?` (composite FK to `memberships_id_org_key`), `team`;
    - `resolved_at`, `closed_at`;
    - `idempotency_key` with `UNIQUE(org_id, idempotency_key)`;
    - check constraints pinned to the value lists;
    - the two doc 04 §4.3 indexes.
  - `ticket_events`: `ticket_id`, `type`, `from_status`, `to_status`, `note`, `actor_user_id`,
    `actor_role`, `created_at`.
  - Migrations: `pnpm db:generate --name maintenance_tickets`, then a custom
    `maintenance_rls`:
    - RLS enable + force + `tenant_isolation` on both tables;
    - an append-only trigger on `ticket_events` (copy the `audit_log` one);
    - column-level INSERT for `app_rw` as in `drizzle/0005`.
- **Permissions:** add `ticket.view` and `task.view` (read) to `permissions.ts`
  (`PERMISSIONS`, `PERMISSION_MATRIX`, `PERMISSION_KIND`) **and** doc 03 §3.5 in the same
  commit (`authorize.test.ts` compares them). Don't add them to `SUPPORT_VIEW_PERMISSIONS`.
- **Service** `src/server/maintenance/` (`common.ts`, `tickets.ts`, `index.ts`):
  - `createTicket` (triage roles only in this ticket; maintenance and residents come in 02 and
    03):
    - location checks through the inventory loaders, read-only;
    - an archived property → `INVALID_TRANSITION`;
    - idempotency key;
    - a `created` event and `ticket.created` audit row.
  - `listTickets`: filters, the spec's order, paged; property scope in the `WHERE`.
  - `getTicket`: detail and the timeline, oldest first.
  - `loadTicket(tx, ctx, permission, id)` → `authorize()` with
    `{propertyId, residentUserId, assigneeMembershipId}`. The resident's user id comes from a
    join to `residents.user_id`.
- **Pages:**
  - `/o/[orgSlug]/maintenance`: queue with filters in the URL, empty state;
  - `/maintenance/new`: property → room → bed selects, category, priority, title,
    description, where;
  - `/maintenance/[ticketId]`: detail, timeline;
  - `actions.ts` and `page-guard.ts`, as in `properties/`.
- **Nav:** append a "Maintenance" section (`ticket.view`, new icon name) to `nav-items.ts`.
- **Errors, audit:** append `ticket.created` to `AUDIT_ACTIONS`.
- **Tests:**
  - `tests/db/maintenance-tickets.test.ts`: AC1, AC3 (scope, order, filters, paging,
    idempotency, location validation);
  - `src/server/identity/read-only.test.ts` (new permissions classified);
  - `authorize.test.ts` passes unchanged.

## Notes
- **Files:**
  - `src/server/db/schema.ts` (append block);
  - `drizzle/00NN_maintenance_tickets.sql`, `drizzle/00NN_maintenance_rls.sql`, `drizzle/meta/*`;
  - `src/server/identity/permissions.ts`, `docs/design/03-api-contract.md` §3.5 (two new rows
    only);
  - `src/server/audit/actions.ts` (append);
  - `src/components/shell/nav-items.ts` (append a section + icon);
  - `src/server/maintenance/**`, `src/app/o/[orgSlug]/maintenance/**`,
    `src/components/maintenance/**`;
  - `tests/db/maintenance-tickets.test.ts`.
- **Clash watch with `allocation-and-check-in`:** they also append to `schema.ts`, generate
  migrations (renumber at merge as in PARALLEL.md), may touch `permissions.ts` / doc 03 §3.5
  and `nav-items.ts`. Keep every change an appended block with the track's name.
- **Location:** read only through `src/server/inventory` (`loadProperty`, rooms, `loadBed`,
  `assertPropertyWritable`). Never import `stays`.
- `ticket.view` and `task.view` are both added here so the matrix changes once; tasks come in
  ticket 04.
