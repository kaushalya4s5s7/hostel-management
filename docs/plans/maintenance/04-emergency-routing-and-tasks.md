---
type: ticket
id: maintenance-04
feature: maintenance
status: ready-for-agent
spec: docs/specs/maintenance.md
depends_on: [maintenance-02]
acs: [AC8, AC11, AC12]
---

# 04 Emergency routing and staff tasks (F12.2, F14.1)

Two ways of routing work to people:
- an emergency ticket emails the property's owners, admins, wardens and assignee at once;
- a warden hands out tasks that land in the assignee's "My work".

## Steps
- **Emergency routing:**
  - In `createTicket` (priority `emergency`) and `setTicketPriority` (to `emergency` from
    anything else), inside the transaction, compute the recipients:
    - active owner/admin/warden memberships whose scope covers the property;
    - plus the assignee;
    - distinct users, emails from the user table.
  - Write an `emergency_routed` event with the count, but no addresses.
  - After commit, `sendMail(ticketEmergencyMail(...))` to each, with `demo: ctx.isDemo`.
  - An idempotent retry (same key, or a no-op priority change) sends nothing.
- **Mail:** append the `ticket_emergency` kind to `src/server/mail/message.ts` and a template to
  `templates.ts`.
  - Content: organisation, property, location, category, title, link
    `/o/<slug>/maintenance/<id>`.
  - No description, no resident contact data.
- **Tasks:**
  - Schema (append to the maintenance block):
    - `tasks`: `property_id`, `title`, `details`, `assignee_membership_id`, `due_on` (date),
      `status` (`open`/`done`/`cancelled`), `ticket_id?`, `created_by`, `idempotency_key`
      unique per org;
    - composite FKs with `org_id`;
    - RLS in a custom migration `maintenance_tasks_rls`.
  - `createTask`:
    - triage roles;
    - eligible assignees are owner/admin/warden/maintenance in scope, else
      `ASSIGNEE_NOT_ELIGIBLE`;
    - a ticket in the same property, else `VALIDATION_FAILED`;
    - idempotency key.
  - `updateTask`: triage roles edit, reassign or cancel; the assignee only marks `done`.
  - `listTasks`: `task.view`, `own` → assignee filter.
  - Overdue is computed with `propertyDate()` and the Clock.
- **"My work":** tasks join the assigned tickets, overdue first. A "Tasks" tab in the
  Maintenance section for triage roles, and a "New task" form (also offered from a ticket's
  detail).
- **Audit:** append `task.created` and `task.updated` to `AUDIT_ACTIONS`.
- **Tests:**
  - `tests/db/maintenance-emergency.test.ts`: AC11, with the capture mailer for recipients and
    content, a throwing mailer for failure, retry and re-raise;
  - `tests/db/maintenance-tasks.test.ts`: AC12 with a fake Clock, and AC8 (tasks part:
    maintenance sees only their own, another's → `NOT_FOUND`).

## Notes
- **Files:**
  - `src/server/maintenance/**` (`emergency.ts`, `tasks.ts`);
  - `src/server/mail/message.ts`, `src/server/mail/templates.ts` (append kind + template, plus
    its case in `templates.test.ts`);
  - `src/server/db/schema.ts` (maintenance block), new `drizzle/` migrations;
  - `src/server/audit/actions.ts`;
  - `src/app/o/[orgSlug]/maintenance/**`, `src/components/maintenance/**`;
  - `tests/db/maintenance-emergency.test.ts`, `tests/db/maintenance-tasks.test.ts`.
- **No outbox:** mail goes out after commit, as invitations do (spec Decisions). Add a KD row to
  `docs/tech-debt.md` (KD id agreed with the coordinator) for "emergency mail lost on a crash
  between commit and send → outbox in feature 5".
- **Clash watch:** `mail/message.ts` and `templates.ts` may also get a kind from
  `allocation-and-check-in` (e.g. a check-in confirmation): append inside a marked block.
