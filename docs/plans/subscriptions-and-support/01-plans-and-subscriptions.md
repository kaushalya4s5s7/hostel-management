---
type: ticket
id: subscriptions-and-support-01
feature: subscriptions-and-support
status: ready-for-agent
spec: docs/specs/subscriptions-and-support.md
depends_on: []
acs: [AC1, AC2]
---

# 01 Plans, subscriptions and effective status (F17.1)

## Steps
- **Schema:**
  - `plans` (global; seeded in a custom migration with `ON CONFLICT DO NOTHING`; `app_rw`
    may only `SELECT`);
  - `subscriptions` (org_id `UNIQUE`, plan_id, trial_ends_at, current_period_end, status
    override, with RLS);
  - a backfill for existing organisations (the demo organisation gets `active` on Business).
- **Service** `src/server/subscriptions/`:
  - `effectiveStatus(row, now)`: pure, with `TRIAL_DAYS` and `GRACE_DAYS` from env (appended);
  - `subscriptionFor(tx, orgId)`;
  - `usage(tx, orgId)` (non-archived beds and properties).
- **Sign-up:** `signUpOwner` creates the trial subscription in its existing transaction. This
  is a small edit in `src/server/identity/sign-up.ts`, allowed for this track.
- **Demo seed:** `seedDemo` makes sure the demo subscription is active on Business.
- **Page:** `/o/[orgSlug]/plan` (owner and admin): plan, status, dates and usage bars. Add a
  nav item to the user menu or the sidebar.
- **Tests:** AC1 and AC2, at the exact boundaries on a fake clock.
