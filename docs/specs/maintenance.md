---
type: spec
feature: maintenance
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/maintenance/
adrs: [ADR-005, ADR-008, ADR-010, ADR-011]
requirements: [F12.1, F12.2, F14.1, F15.1, N2, N4, N5, N7]
---

# Spec: Maintenance

## Problem and why now
Repairs get lost. A resident reports a leaking tap to the warden on WhatsApp, the warden tells
a plumber by phone, and nobody can say a week later whether it was fixed, by whom, or why it
leaks again. A gas smell at night waits until someone reads the group chat. PRD FR-12 asks for
complaints with a category, description and photo, assignment, priority, status updates,
close and reopen, and the responsible team shown. Emergencies route immediately,
attachments are restricted, and the closure history can't be changed. FR-14 adds that
maintenance staff see their assigned work and nothing financial or identity-related.

Inventory (feature 2) and residents (feature 3) exist, so a complaint can name a place and a
person. This is the first feature that gives the maintenance role and the resident portal
real work to do.

It is fixed when:
- a resident reports a problem from the portal and later sees who took it and how it was resolved;
- the plumber sees only their own jobs and closes the loop from their phone;
- the owner gets an email within seconds of an emergency;
- a reopened complaint still shows its whole earlier history.

Words: the record is a **ticket** in code, tests and docs (GLOSSARY). Screens may say
"complaint" to residents and "ticket" to staff. A **task** is staff work, optionally linked to a
ticket.

## Scope
- **In:**
  - tickets: raise (staff and resident portal), category, priority, location, description,
    photos;
  - the staff queue;
  - assignment and the responsible team;
  - the status timeline with its allowed transitions;
  - resolve, close and reopen;
  - emergency routing by email;
  - staff tasks (F14.1 "assign tasks") and the maintenance member's "My work" view;
  - demo data, the isolation and audit sweep.
- **Out (explicitly):**
  - SLA timers, escalation ladders and automatic closure of resolved tickets (they need the
    job runner, feature 5);
  - in-app notifications and email for routine status changes (feature 11 `communications`);
  - an outbox table (see Decisions);
  - vendors and costs of repairs (expenses, feature 10);
  - recurring or preventive maintenance;
  - housekeeping, inspections and asset registers (PRD Phase 2);
  - changing a bed's condition automatically: staff still use `setBedCondition`
    (feature 2);
  - deleting a ticket, an event or a photo (never).

**Assumption: a ticket does not depend on a stay.** Allocation (feature 4,
`allocation-and-check-in`) is planned in parallel, so this feature never reads `stays`.
- **Staff:** they raise a ticket against a location: a property, and optionally a room in it
  and a bed in that room.
- **Residents:** they raise one against their profile's property
  (`residents.preferred_property_id`, the same scope rule as the residents spec's Decisions),
  with a free-text "where" note.
- **After feature 4:** a later change may fill the room and bed from the resident's active stay.
  Nothing here blocks that.

## Behaviour (what, not how)
Headings follow the PRD capability split; the tickets do too.

### Permissions (doc 03 §3.5 delta)
Two **read** permissions are added, so a read-only organisation (F17.3) still sees its tickets
and tasks:
- `ticket.view` (tickets, their photos and timeline);
- `task.view`.

The existing write permissions `ticket.manage` and `task.manage` are unchanged.

| Permission | owner | admin | warden | accountant | maintenance | resident |
|---|---|---|---|---|---|---|
| `ticket.view` **(new, read)** | ● | ● | ● | — | ◐ (assigned) | ◐ (own) |
| `ticket.manage` (exists, write) | ● | ● | ● | — | ◐ (assigned) | ◐ (own) |
| `task.view` **(new, read)** | ● | ● | ● | — | ◐ (assigned) | — |
| `task.manage` (exists, write) | ● | ● | ● | — | ◐ (assigned) | — |

- **Triage roles:** owner, admin and warden hold `ticket.manage` in full. They are the only
  ones who assign, change priority, close without resolution and create tasks.
- **Maintenance (◐ assigned):**
  - sees and works only the tickets and tasks assigned to their membership;
  - raises tickets in their property scope.
- **Resident (◐ own):**
  - sees only tickets about their own resident record;
  - raises one, adds photos, confirms a resolution and reopens.
- **Accountant:** no access. The Maintenance section is not in their navigation; the pages are
  404 and the actions `FORBIDDEN`.
- **Support operators** under a support access grant get neither view permission. Ticket text
  is resident-written and not needed for support (least privilege, F17.3).

### F12.1: raising a ticket
- **Fields:**
  - category: `electrical`, `plumbing`, `furniture`, `appliance`, `internet`, `cleaning`,
    `pest_control`, `security`, `other`;
  - priority: `low`, `normal` (default), `high`, `emergency`;
  - title (1–120 characters);
  - description (1–2,000 characters);
  - location;
  - an optional resident the ticket concerns.
- **Location:**
  - the property is required; the room and bed are optional;
  - a room must belong to the property and a bed to the room, else `VALIDATION_FAILED` with a
    field error;
  - a free-text "where" note (≤ 200 characters, e.g. "2nd floor common bathroom") **[added]**;
  - an archived property refuses new tickets with `INVALID_TRANSITION`.
- **Staff (triage roles):** raise in their property scope; a property outside it → `NOT_FOUND`.
  A linked resident must be visible to them (`resident.view`), else `NOT_FOUND`.
- **Maintenance:**
  - raises in their scope (PRD FR-12 "resident/admin/maintenance initiates");
  - the ticket is assigned to themselves at creation (status `assigned`, team Maintenance), so it
    appears in their work **[added]**;
  - they can't link a resident (no `resident.view`).
- **Resident (portal "Complaints"):**
  - the property is their profile's preferred property; a resident without one gets
    `RESIDENT_NO_PROPERTY` ("Ask the office to add your property first.");
  - they choose category, priority, title, description and the "where" note;
  - the ticket is linked to their resident record.
- **Retry:** `createTicket` carries an `idempotencyKey` (UUID, ADR-008). A retry with the same
  key returns the first ticket: no second row, event, audit row or email.
- **New tickets:** start `open`, with a `created` event on the timeline.

### F12.1: the queue and the detail page
**Queue:** the Maintenance section for triage roles, `/o/[orgSlug]/maintenance`.
- Filters: status (default: everything not closed), priority, category, property, assignee
  (including "unassigned").
- Order: emergency, high, normal, low; then oldest first.
- Paged: 20 per page (A5).
- Each row: title, category, priority, status, location, age, assignee and team.

**Detail:**
- the fields, location, linked resident (name, with a link to the resident's page only for
  roles with `resident.view`);
- photos;
- the responsible team and assignee;
- `resolved_at` / `closed_at`;
- the **timeline**: every event, oldest first, each with actor, time, from → to status and
  note.

The actions are shown only to roles that may use them.

### F12.1: assignment, responsible team, priority
- **`assignTicket(ticketId, assigneeMembershipId, fromStatus)`** (triage roles):
  - The assignee must be an active `maintenance` or `warden` membership of this organisation
    whose property scope covers the ticket's property.
    - Another eligible-looking member (accountant, resident, revoked, other property) →
      `ASSIGNEE_NOT_ELIGIBLE`.
    - Another organisation's membership id → `NOT_FOUND`.
  - The status becomes `assigned` from `open`, `reopened`, `assigned` (reassign) or
    `in_progress` (reassign).
  - The **responsible team** is the assignee's role at assignment ("Maintenance" or "Warden"),
    shown with the assignee's name. Unassigned shows "Not yet assigned".
  - If the assignee is revoked later, the ticket keeps them and the queue flags "assignee no
    longer active" until it is reassigned.
- **`setTicketPriority(ticketId, priority)`** (triage roles):
  - any status but `closed`;
  - a `priority_changed` event;
  - raising to `emergency` routes it (F12.2).

### F12.1: status timeline and allowed transitions
Statuses: `open`, `assigned`, `in_progress`, `resolved`, `closed`, `reopened`.

| From | To | Action | Who |
|---|---|---|---|
| `open`, `reopened`, `assigned`, `in_progress` | `assigned` | `assignTicket` | triage roles |
| `assigned`, `reopened` | `in_progress` | `updateTicketStatus` (start) | the assignee, triage roles |
| `assigned`, `in_progress`, `reopened` | `resolved` | `updateTicketStatus` (resolve; resolution note required, 1–1,000 characters) | the assignee, triage roles |
| `resolved` | `closed` | `confirmResolution` (resident, own ticket) / `closeTicket` (triage roles) | resident, triage roles |
| `open`, `assigned`, `in_progress`, `reopened` | `closed` | `closeTicket` with a reason (duplicate, not reproducible, withdrawn) **[added]** | triage roles |
| `resolved`, `closed` | `reopened` | `reopenTicket` with a reason, within `TICKET_REOPEN_DAYS` (default 7) of `resolved_at`/`closed_at` **[added]** | resident (own), triage roles |

- **Refusals:** anything else → `INVALID_TRANSITION`, and nothing changes.
  - `open → in_progress` without an assignee is refused.
  - Maintenance can't close, reopen, assign or change priority → `FORBIDDEN`.
  - A resident can't start, resolve or assign → `FORBIDDEN`.
- **Stale screens and retries:** every status action carries `fromStatus` (what the screen
  showed).
  - If the ticket has moved on since → `INVALID_TRANSITION` ("This ticket changed meanwhile.
    Reload to see its current state.").
  - A retry of the action that just succeeded (same actor, same from → to as the latest event)
    returns the ticket unchanged, with no new event or audit row (invariant 7).
- **Reopen:**
  - keeps the assignee and team;
  - sets the status to `reopened`;
  - clears nothing from the timeline. `resolved_at`/`closed_at` on the row show the latest
    values; every earlier one stays in the events.
- **Closure history is immutable (F12.2):**
  - ticket events are append-only: the database refuses `UPDATE` and `DELETE` for the app role;
  - a ticket is never deleted;
  - closing writes `closed_at` and an event; reopening adds an event, never edits one.
- **Notes:** every note on the timeline is visible to the resident the ticket concerns. The form
  says so; there are no internal notes in this feature.

### F12.1: photos
- **Who adds them:** up to `TICKET_MAX_PHOTOS` (default 3) **[added]** per ticket, added by the
  raiser, the linked resident, the assignee (completion evidence, PRD complaint workflow) or a
  triage role, while the ticket is not `closed` (else `INVALID_TRANSITION`).
- **Upload:** reuses the residents feature's storage (ADR-011):
  - `requestTicketPhotoUpload` returns a presigned POST limited to `MAX_UPLOAD_BYTES` and the
    declared type;
  - `confirmTicketPhotoUpload` checks the object exists and its first bytes match.
- **Restricted attachments (F12.2):** JPEG, PNG and WebP only.
  - PDF or anything else → `FILE_TYPE_NOT_ALLOWED`;
  - over the size → `FILE_TOO_LARGE`;
  - more than the limit → `TOO_MANY_PHOTOS`;
  - first bytes not matching → `UPLOAD_MISMATCH`;
  - missing object → `UPLOAD_MISSING`.
- **Confirm:** idempotent. Photos are never deleted.
- **Raising with photos:** the photos are uploaded right after `createTicket` returns, to the new
  ticket (doc 03 delta: `photoIds[]` on `createTicket` is replaced by this two-step flow,
  because a file needs its ticket as owner).
- **Download:** `GET /api/ticket-photos/:documentId?org=<slug>`.
  - It calls `authorize(ticket.view)` on the ticket, then answers with a 302 to a 60 s
    presigned GET (attachment, nosniff).
  - Every refusal is 404: signed out, without `org`, another organisation, another resident,
    a maintenance member not assigned, a pending upload.
  - A ticket photo is never served by `/api/documents/:id`, and resident documents never
    appear on tickets.

### F12.2: emergency routing
- **When:** a ticket is created as `emergency` or raised to `emergency`.
- **In the same transaction:**
  - an `emergency_routed` event records how many people are being told;
  - after commit, one email (`ticket_emergency`) goes to each distinct user who is:
    - an active owner, admin or warden whose property scope covers the ticket's property;
    - the assignee, if there is one.
- **Mail content:** organisation, property, location, category, title and a link to the
  ticket. It never includes the description, the resident's phone, email or documents, or any
  token.
- **Delivery:** through `sendMail()` (never throws). A failure is logged (`mail.send_failed`)
  and never undoes the ticket. Demo-organisation mail is captured (ADR-021).
- **Once per escalation:**
  - a retry of the same create or priority change sends nothing more;
  - lowering the priority and raising it again routes again.
- **In the app:** the queue shows emergencies first with an "Emergency" label (text, not colour
  alone).

### F14.1: tasks and the maintenance work view
- **`createTask`** (triage roles; `task.manage`):
  - property, title (1–120), optional details (≤ 1,000), assignee, due date (`YYYY-MM-DD`,
    property's calendar), optional ticket in the same property, and an `idempotencyKey`;
  - the assignee must be an active owner, admin, warden or maintenance membership whose scope
    covers the property, else `ASSIGNEE_NOT_ELIGIBLE`;
  - a ticket in another property → `VALIDATION_FAILED`.
- **`updateTask`:**
  - triage roles may edit, reassign or cancel (`open` → `cancelled`);
  - the assignee (◐) may only mark it `done` (`open` → `done`);
  - anything else → `INVALID_TRANSITION` / `FORBIDDEN`;
  - a task is never deleted.
- **Overdue:** shown when the due date is before today in the property's time zone
  (`propertyDate`, Clock) and the status is `open` **[added]**.
- **"My work"** (`/o/[orgSlug]/maintenance` for the maintenance role; a "My work" tab for
  wardens):
  - their assigned tickets that are not closed, emergency first;
  - their open tasks, overdue first.
- **What maintenance sees** (F14 AC):
  - ticket fields, location, photos, timeline and the linked resident's display name only;
  - never a phone, email, ID, document, invoice or ledger.
  - The Residents section stays 404 for them, as today.
- **Navigation:**
  - one "Maintenance" section (`ticket.view`) in the management shell;
  - "Complaints" in the portal's bottom navigation.

### Audit
Every write writes one audit row in its transaction (invariant 6). The new actions go into
`AUDIT_ACTIONS`:
- `ticket.created`, `ticket.assigned`, `ticket.priority_changed`, `ticket.status_changed`
  (start, resolve, close, confirm), `ticket.reopened`, `ticket.photo_added`;
- `task.created`, `task.updated`.

The before/after holds the status, priority, assignee, category and location ids. It never
holds the description, notes, file names or contact details.

## Acceptance criteria
- AC1: (F12.1 raise, staff) Given a warden scoped to P1, when they create a ticket in P1 with a
  category, priority, title, description, a room of P1 and a bed of that room, then it is
  `open`, its timeline has one `created` event and one `ticket.created` audit row exists.
  - An unknown category or priority, an empty title, a room of another property, or a bed of
    another room → `VALIDATION_FAILED` with field errors.
  - A P2 property → `NOT_FOUND`; an archived property → `INVALID_TRANSITION`.
  - A second call with the same `idempotencyKey` returns the same ticket id, and there is still
    one ticket, one event and one audit row.
- AC2: (F12.1 raise, maintenance) A maintenance member scoped to P1 creates a ticket in P1 → it
  is `assigned` to their own membership with team "Maintenance" and appears in their "My work".
  - In P2 → `NOT_FOUND`.
  - With a `residentId` → `FORBIDDEN`.
- AC3: (F12.1 queue) The queue lists tickets ordered emergency, high, normal, low, then oldest
  first, and paged 20 per page. Each filter (status, priority, category, property, assignee,
  unassigned) narrows the result.
  - A warden scoped to P1 never sees a P2 ticket in the list, and gets `NOT_FOUND` for its
    detail.
  - A bad filter value → `VALIDATION_FAILED`.
- AC4: (F12.1 assign, team) A triage role assigns an open ticket to an active maintenance or
  warden member whose scope covers its property → `assigned`, an `assigned` event, and the
  detail shows the assignee's name and team. Reassigning adds a second event.
  - An accountant, resident, revoked or out-of-scope member as assignee →
    `ASSIGNEE_NOT_ELIGIBLE`.
  - Another organisation's membership id → `NOT_FOUND`.
  - Maintenance calling `assignTicket` or `setTicketPriority` → `FORBIDDEN`.
- AC5: (F12.1 transitions) Every allowed transition in the table succeeds for its roles and
  writes one event and one audit row. Every other pair of (status, action) → `INVALID_TRANSITION`
  with the row and timeline unchanged.
  - Resolving without a note → `VALIDATION_FAILED`.
  - A stale `fromStatus` → `INVALID_TRANSITION`.
  - Repeating the request that just succeeded returns the same ticket with no new event or
    audit row.
  - Two concurrent resolves of one ticket produce exactly one `resolved` event.
- AC6: (F12.1 close/reopen) A resident confirming their resolved ticket, or a triage role closing
  it, makes it `closed` with `closed_at`.
  - A triage role closes an open ticket only with a reason.
  - Within `TICKET_REOPEN_DAYS`, the resident (own) or a triage role reopens a resolved or closed
    ticket with a reason → `reopened`, same assignee.
  - After the window (fake Clock) → `INVALID_TRANSITION`.
  - Maintenance calling close or reopen → `FORBIDDEN`.
- AC7: (F12.2 immutable history, F12 AC) After resolve → close → reopen → resolve, the timeline
  lists every event in order with its actor, time and note.
  - As `app_rw`, `UPDATE` or `DELETE` on a ticket event fails.
  - No service deletes a ticket or a photo.
- AC8: (F14 AC, maintenance view) A maintenance member sees exactly the tickets and tasks
  assigned to them, in "My work" and in lists.
  - An unassigned ticket, or one assigned to someone else, → `NOT_FOUND` (detail, actions,
    photo route).
  - Their ticket view contains the linked resident's display name but no phone, email,
    document or ledger data.
  - They can start and resolve their ticket and add a photo.
  - The Residents section is 404 for them.
- AC9: (F12 AC, F15.1 portal) A resident with a preferred property raises a ticket from
  `/portal` → it is linked to them in that property. Without a preferred property →
  `RESIDENT_NO_PROPERTY`.
  - Their list and detail show the status, the assignee's name and team, the resolution note,
    `resolved_at` and the whole timeline.
  - Another resident's ticket → `NOT_FOUND`.
  - A resident calling assign, start, resolve, priority or a task action → `FORBIDDEN`.
- AC10: (F12.1 photos, F12.2 restricted attachments) For a ticket the caller may change:
  - a JPEG, PNG or WebP within `MAX_UPLOAD_BYTES` is accepted, up to `TICKET_MAX_PHOTOS`;
  - the next one → `TOO_MANY_PHOTOS`;
  - a PDF → `FILE_TYPE_NOT_ALLOWED`;
  - an oversize file → `FILE_TOO_LARGE`;
  - a `.png` whose bytes are HTML → `UPLOAD_MISMATCH`;
  - a closed ticket → `INVALID_TRANSITION`;
  - confirming twice gives one photo.

  `GET /api/ticket-photos/:id`:
  - gives an authorised viewer a 302 to a 60 s presigned URL with attachment disposition;
  - gives 404 to another organisation, another resident, an unassigned maintenance member,
    and a signed-out caller;
  - `/api/documents/:id` returns 404 for a ticket photo.
- AC11: (F12.2 emergency routing) Creating an emergency ticket in P1, or raising one to
  emergency, writes an `emergency_routed` event in the same transaction. After commit, it sends
  one captured `ticket_emergency` mail to each active owner, admin and warden whose scope covers
  P1, plus the assignee.
  - No mail goes to a warden scoped only to P2, an accountant, an unassigned maintenance member
    or a resident.
  - The mail contains no description, phone or email of the resident.
  - A create retried with the same key sends no second mail.
  - Lowering then raising the priority sends again.
  - A mail backend that throws still leaves the ticket created.
- AC12: (F14.1 tasks) A triage role creates a task for an eligible member in P1 with a due date
  and an optional P1 ticket.
  - An ineligible assignee → `ASSIGNEE_NOT_ELIGIBLE`; a P2 ticket → `VALIDATION_FAILED`.
  - The assignee marks it `done`; the assignee can't edit or cancel it (`FORBIDDEN`).
  - A task past its due date in the property's time zone shows as overdue (fake Clock).
  - The same `idempotencyKey` gives one task.
  - Maintenance sees only their own tasks; another's → `NOT_FOUND`.
- AC13: (permissions) `ticket.view` and `task.view` exist in `permissions.ts` and doc 03 §3.5
  with the grants above, classified `read` in `PERMISSION_KIND`. `authorize.test.ts` still
  matches the doc cell by cell.
  - An accountant has no Maintenance section, gets 404 on its pages and `FORBIDDEN` on its
    actions.
  - In a `read_only` organisation the queue, detail, "My work", portal complaints and the photo
    route work, and every ticket or task write → `ORG_READ_ONLY`.
  - A support operator under a grant can't open tickets (`FORBIDDEN`).
- AC14: (isolation, audit) Every new server action and the photo route, called with another
  organisation's ids → `NOT_FOUND`, and nothing changes.
  - The new tables have RLS enabled and forced with `tenant_isolation`.
  - Every write writes exactly one audit row with the documented action.
  - `tests/db/isolation-and-audit.test.ts` lists every new action and audit case.
- AC15: (demo) After `pnpm db:seed-demo`, the demo organisation has tickets in every status
  (one emergency, one reopened with history), photos excluded, and tasks (one overdue).
  - The demo maintenance account sees its assigned work.
  - The demo resident sees their own complaints.
  - Seeding twice changes nothing.

## Edge cases and failure modes
- **Concurrency:** every ticket write locks the ticket row (`FOR UPDATE`) before checking
  `fromStatus`. Two staff resolving or assigning at once → one wins; the other gets
  `INVALID_TRANSITION`, or for assign a sequential reassign with two events.
- **Double submit / network retry:**
  - `createTicket` and `createTask` carry an idempotency key with a unique constraint;
  - status actions use the `fromStatus` rule above;
  - photo confirm is idempotent.
- **Mail outage or crash after commit:**
  - the ticket and its `emergency_routed` event exist, but some emails may not;
  - the failure is logged without the address;
  - the queue still shows the emergency first.
  - A crash between commit and send loses the email; this is the same gap as today's
    invitations (see Decisions; tracked as debt until the outbox exists).
- **Assignee revoked or rescoped:** the ticket keeps the assignee and is flagged in the queue.
  The revoked person can no longer sign in, so they see nothing.
- **Resident record changes:**
  - a resident whose preferred property changes keeps seeing their earlier tickets (ownership,
    not property, decides for residents, ADR-005);
  - a staff-raised ticket for a resident without a portal account becomes visible to them once
    they accept the invitation.
- **Read-only organisation:** a resident can't raise a ticket (`ORG_READ_ONLY`). The message
  tells them to contact the property directly. Emergencies are not an emergency service.
- **Property archived:**
  - no new tickets or tasks;
  - existing ones can still be worked, resolved and closed, so nothing is stranded.
- **Big lists:** queue and "My work" are paged with indexed order (doc 04 §4.3 ticket indexes) up
  to a 20,000-bed organisation (N1).
- **Pending photos:** an upload that is never confirmed stays `pending_upload`, is not counted
  toward the limit and is not shown. Feature 5's job runner sweeps it.

## Non-functional
- **Speed:** p95 under 300 ms server time for the queue, "My work" and detail reads.
- **Privacy (N6, F14 AC):**
  - no description, note, file name, phone or email in logs or audit before/after;
  - presigned URLs are never logged;
  - the emergency email carries no personal data of the resident.
- **Limits (env module, README config table, doc 09 §9.5):**
  - `TICKET_MAX_PHOTOS` (3) and `TICKET_REOPEN_DAYS` (7) are new;
  - `MAX_UPLOAD_BYTES` and the page sizes are reused.
- **Accessibility (N13):**
  - priority and status are shown as text labels, never colour alone;
  - 320 px for the portal form and "My work";
  - keyboard operable;
  - errors next to their fields; inputs kept after an error; the submit is disabled while
    pending.

## Decisions
- **Interpretations (to register in doc 01 §1.6 in the last ticket):**
  - "Responsible team" (F12.2) = the assignee's role at assignment (Maintenance or Warden),
    shown with their name. There is no separate team entity.
  - "Emergency issues route immediately" (F12.2) = an email to the property's owners, admins and
    wardens plus the assignee, right after commit, and first place in the queue.
    WhatsApp/SMS stay out (doc 01 §1.4).
  - "Restrict attachments" (F12.2) = images only (JPEG/PNG/WebP), at most `TICKET_MAX_PHOTOS`,
    the residents' size cap and magic-number check, private download, never deleted.
  - "Closure history immutable" (F12.2) = append-only ticket events (database-enforced) and no
    deletes. The ticket row keeps only the current state.
  - "Assign tasks" (F14.1) = the `tasks` of doc 04 §4.2.8, limited to create, reassign, done and
    cancel.
  - "Maintenance staff see assigned work" (F14 AC) = ◐ assigned on the new `ticket.view` and
    `task.view`.
  - Categories are a fixed list in code (PRD names "category" without values). Making them
    configurable per organisation is a later change.
- **Doc 03 deltas (written in the last ticket):**
  - `ticket.view` and `task.view` rows;
  - `createTicket` without `photoIds` (two-step photos), with `idempotencyKey` ✱;
  - new actions `setTicketPriority`, `closeTicket`, `requestTicketPhotoUpload`,
    `confirmTicketPhotoUpload`;
  - the route `GET /api/ticket-photos/:documentId`;
  - error codes `ASSIGNEE_NOT_ELIGIBLE` (409), `RESIDENT_NO_PROPERTY` (409),
    `TOO_MANY_PHOTOS` (409).
- **Photos reuse `documents`:**
  - `owner_type` gains `ticket` in a new migration (the check constraint is widened, never an
    edited migration), and `kind` is `photo`;
  - the residents code already filters `owner_type = 'resident'`, so the two never mix.
- **No outbox yet (question for the human):**
  - ADR-010 and invariant 9 put side effects in an outbox row written in the business
    transaction, but no outbox exists yet: the `jobs` table and runner come with feature 5
    `billing`;
  - mail today is sent after commit by `sendMail()`, which never throws (invitations,
    verification codes). Emergency routing follows that pattern;
  - its durable trace is the `emergency_routed` event written in the transaction;
  - a known-debt row (KD) records "emergency mail can be lost on a crash between commit and
    send; move to the outbox when feature 5 creates it".
  - This keeps the existing architecture, so there is no new ADR. If the human wants the
    outbox now, it becomes its own ticket before ticket 04 and an ADR-010 amendment.
- **Not dependent on stays:** see Scope. Feature 4 may later set the room and bed of a resident's
  ticket from their active stay.
