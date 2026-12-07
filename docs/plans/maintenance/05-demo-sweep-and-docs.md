---
type: ticket
id: maintenance-05
feature: maintenance
status: ready-for-agent
spec: docs/specs/maintenance.md
depends_on: [maintenance-03, maintenance-04]
acs: [AC13, AC14, AC15]
---

# 05 Demo data, permissions and isolation sweep, docs

## Steps
- **Demo seed:** add `seedDemoMaintenance` (idempotent, demo organisation only, direct inserts
  under `withTenant` like `seedDemoResidents`), called by `scripts/seed-demo.ts`:
  - tickets on the demo property in every status, including one emergency and one reopened ticket
    with its earlier resolve/close events;
  - some assigned to the demo maintenance account, some raised by the demo resident;
  - no photos;
  - 3 tasks, one overdue.
- **Permissions sweep (AC13):**
  - an accountant gets 404 on every Maintenance page and `FORBIDDEN` on every action;
  - in a `read_only` organisation every view works and every ticket/task write →
    `ORG_READ_ONLY`;
  - a support operator → `FORBIDDEN`.
- **Isolation and audit sweep (AC14):**
  - add every maintenance server action (staff and portal) and the photo route to
    `SERVER_ACTIONS` in `tests/db/isolation-and-audit.test.ts`;
  - add every new audit action to `AUDIT_CASES`;
  - the RLS catalogue test covers `tickets`, `ticket_events` and `tasks`.
- **Docs:**
  - ARCHITECTURE rows (`src/server/maintenance`, the pages, the portal complaints, the photo
    route);
  - README features and config rows;
  - doc 03: the actions table for F12/F14, the route, error codes `ASSIGNEE_NOT_ELIGIBLE`,
    `RESIDENT_NO_PROPERTY`, `TOO_MANY_PHOTOS`, and the `createTicket` delta;
  - doc 01 §1.6 register rows for the spec's **[added]** items and interpretations;
  - doc 04 §4.2.8 `tasks`/`tickets` column deltas (location note, idempotency key).
- **Tests:**
  - `tests/db/maintenance-permissions.test.ts` (AC13);
  - the sweep (AC14);
  - `tests/db/demo-maintenance.test.ts` (AC15: seed twice → no change; the demo maintenance and
    resident accounts see their work).

## Notes
- **Files:**
  - `scripts/seed-demo.ts`, `src/server/maintenance/demo.ts`;
  - `tests/db/isolation-and-audit.test.ts` (append), `tests/db/maintenance-permissions.test.ts`,
    `tests/db/demo-maintenance.test.ts`;
  - `ARCHITECTURE.md`, `README.md`, `docs/design/01-requirements.md` §1.6,
    `docs/design/03-api-contract.md`, `docs/design/04-high-level-design.md` §4.2.8.
- **Clash watch:** `seed-demo.ts`, the sweep test, ARCHITECTURE, README and doc 03 are edited by
  `allocation-and-check-in`'s last ticket too. Append own rows only.
- `demo.test.ts` expects demo rows with a null actor and counts `demo.seeded`. Write no per-row
  audit in the seed (residents-05 decision).
