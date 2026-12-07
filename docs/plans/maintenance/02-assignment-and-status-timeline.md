---
type: ticket
id: maintenance-02
feature: maintenance
status: ready-for-agent
spec: docs/specs/maintenance.md
depends_on: [maintenance-01]
acs: [AC2, AC4, AC5, AC6, AC7, AC8]
---

# 02 Assignment, status timeline, close/reopen and "My work" (F12.1, F14 AC)

A warden assigns a ticket to the plumber, who starts and resolves it from "My work". The
warden closes it, and a reopen keeps the whole history.

## Steps
- **`assignTicket`:**
  - eligibility: an active `maintenance`/`warden` membership whose scope covers the property;
    otherwise `ASSIGNEE_NOT_ELIGIBLE` (new code, 409);
  - another organisation's membership id → `NOT_FOUND`;
  - `team` from the assignee's role;
  - an `assigned` event.
- **`setTicketPriority`:** triage roles only; not on `closed`.
- **Status actions:**
  - `updateTicketStatus` (start, resolve with a required note);
  - `closeTicket` (resolved → closed, or unresolved with a required reason);
  - `reopenTicket` (reason; within `TICKET_REOPEN_DAYS` of `resolved_at`/`closed_at` by the
    Clock).
- **One transition table in code** (the spec's table) used by every action:
  - lock the ticket `FOR UPDATE`, check `fromStatus`;
  - a retry of the last event (same actor, same from → to) returns the ticket without a new
    event or audit row;
  - anything else → `INVALID_TRANSITION`.
- **Role guards:** `authorize()` returns `own` for maintenance and residents, so triage actions
  refuse `own` with `FORBIDDEN`. Maintenance may start and resolve only their assigned
  tickets.
- **`createTicket` for maintenance:** self-assigned at creation (`assigned`, team Maintenance);
  `residentId` → `FORBIDDEN` (AC2).
- **"My work":** `/o/[orgSlug]/maintenance` renders the assigned, not-closed tickets for the
  maintenance role (`listTickets` with access `own` → `assignee = ctx.membershipId`), and a
  "My work" tab for wardens. Ticket detail for maintenance shows the resident's display name
  only.
- **Queue flag:** "assignee no longer active" for a revoked assignee.
- **Env:** append `TICKET_REOPEN_DAYS` (default 7) to `env.ts`, `.env.example`, the README
  config table and doc 09 §9.5.
- **Audit:** append `ticket.assigned`, `ticket.priority_changed`, `ticket.status_changed` and
  `ticket.reopened` to `AUDIT_ACTIONS`.
- **Tests:**
  - `tests/db/maintenance-workflow.test.ts`:
    - AC2, AC4, AC5: the whole table, every disallowed pair, stale `fromStatus`, retry, and a
      real concurrent double resolve on a multi-connection pool;
    - AC6 with a fake Clock;
    - AC7: `app_rw` UPDATE/DELETE on `ticket_events` fails;
    - AC8 (tickets part).

## Notes
- **Files:**
  - `src/server/maintenance/**`, `src/app/o/[orgSlug]/maintenance/**`,
    `src/components/maintenance/**`;
  - `src/server/errors.ts` (append `ASSIGNEE_NOT_ELIGIBLE`);
  - `src/server/audit/actions.ts` (append);
  - `src/server/env.ts`, `.env.example`, `README.md` config table,
    `docs/roadmap/09-implementation-plan.md` §9.5 (one row each);
  - `tests/db/maintenance-workflow.test.ts`.
- **Clash watch:** `errors.ts`, `env.ts`, `.env.example`, the README and doc 09 tables are
  shared with `allocation-and-check-in`. Append inside a marked block.
- Eligibility reads `memberships` / `membership_properties` on `tx`, inside `withTenant` (not
  `withUser`).
- The maintenance view never selects resident phone, email or document columns. Assert it by
  the returned object's keys.
