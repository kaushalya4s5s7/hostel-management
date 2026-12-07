---
type: ticket
id: communications-04
feature: communications
status: ready-for-agent
spec: docs/specs/communications.md
depends_on: [communications-01]
acs: [AC10]
---

# 04 In-app notifications for ticket changes

The maintenance spec deferred routine ticket notices to this feature. A resident sees "Your
complaint was assigned" in their inbox, and a plumber sees "A complaint was assigned to you".

## Steps
- **Service** `src/server/communications/notify.ts`:
  - `notify(tx, ctx, {userIds, kind, title, link, dedupKey})` inserts `notifications` with
    `ON CONFLICT DO NOTHING`, skipping `ctx.userId` (the actor);
  - `link` must be an in-app path;
  - exported from `src/server/communications/index.ts` for other server modules.
- **Maintenance hook** (`src/server/maintenance/workflow.ts`, inside the existing transaction,
  after the event insert; the event id is the dedup key):

  | Event | Recipient |
  |---|---|
  | `assigned` | the assignee membership's user (staff link `/o/<slug>/maintenance/<id>`), and the linked resident's `user_id` if any (portal link `/portal/complaints/<id>`) |
  | `resolved` | the resident |
  | close by triage roles | the resident |
  | `reopened` by the resident | the assignee |

  - Titles are the spec's fixed sentences, with no ticket text.
  - Retries that return early (no new event) never reach the hook, so there is no extra row.
- **Inbox:** the kind label "Complaint" and the link button. No page changes beyond that.
- **Tests:** `tests/db/communications-ticket-notifications.test.ts`, covering AC10:
  - each event and its recipients;
  - the actor is excluded;
  - a reassign notifies the new assignee;
  - a retry gives no duplicate;
  - `INVALID_TRANSITION` writes none;
  - a resident without a portal account gets none;
  - titles hold no ticket text;
  - the link target is `NOT_FOUND` for another user.

  The existing maintenance tests must stay green, unchanged.

## Notes
- **Files:**
  - `src/server/communications/notify.ts`, `index.ts`;
  - `src/server/maintenance/workflow.ts` (and `tickets.ts` only if the maintenance self-assign
    at create should notify; it must not, because the actor is the assignee);
  - `src/components/communications/**` (kind label);
  - `tests/db/communications-ticket-notifications.test.ts`.
- **Dependency direction:** `maintenance` imports `communications`, never the reverse. Check
  `.dependency-cruiser.cjs` allows module-to-module imports (it does for `../mail`). If not,
  stop and report.
- Not audited separately: the ticket event already has its audit row.
- Can run in parallel with tickets 02 and 03 (it touches no email or preference code).
