---
type: ticket
id: subscriptions-and-support-05
feature: subscriptions-and-support
status: ready-for-agent
spec: docs/specs/subscriptions-and-support.md
depends_on: [subscriptions-and-support-04]
acs: [AC6, AC7, AC8]
---

# 05 Support cases, time-limited support access, sweep and docs (F17.2, F17.3)

## Steps
- **Schema:** `support_cases` and `support_messages` (with RLS; the platform reads them
  through a narrow service under `withTenant` per organisation), and `support_access_grants`
  (org_id, operator_user_id, expires_at, revoked_at, reason, with RLS).
- **`support.open`:** a new permission for owner and admin, in `permissions.ts` and the doc 03
  §3.5 row together.
- **Organisation side:** "Help" in the user menu; a case list, new case and thread.
- **Platform side:** `/platform/support`: all cases, reply, set status.
- **Grants:** `grantSupportAccess` / `revokeSupportAccess` (`org.owner`, hours ≤
  `SUPPORT_ACCESS_MAX_HOURS`, the operator must hold a platform role).
- **ctx:** a support operator with an active grant gets a **support context**: role
  `support`, view permissions only, never `document.identity.view`, never writes. Access is
  audited at most once per hour. A banner shows the expiry.
- **Isolation sweep:** add every action to `tests/db/isolation-and-audit.test.ts`.
- **Docs:** ARCHITECTURE, README features and config rows (`TRIAL_DAYS`, `GRACE_DAYS`,
  `SUPPORT_ACCESS_MAX_HOURS`), doc 03 rows.
- **Tests:** AC6, AC7 and AC8.
