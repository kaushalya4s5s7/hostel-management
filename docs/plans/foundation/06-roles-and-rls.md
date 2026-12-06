---
type: ticket
id: foundation-06
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-05]
acs: [AC9, AC10]
---

# 06 Database roles, RLS and withTenant

## Steps
- Bootstrap SQL (idempotent) creating `migrator` (owns tables) and `app_rw` (`NOBYPASSRLS`,
  DML only); migrations run as `migrator`, the app connects as `app_rw` (ADR-005).
- `audit_log` table with `org_id`, RLS enabled and forced, policy on
  `current_setting('app.org_id', true)::uuid`.
- `withTenant(orgId, fn)`: one transaction, `set_config('app.org_id', $1, true)`.
- Tests: role catalogue (owns nothing, NOBYPASSRLS); every table with `org_id` has RLS
  enabled + forced (AC9); isolation, foreign insert rejected, zero rows outside a tenant,
  no leak on the reused pooled connection after commit and rollback (AC10).

## Notes
- Tenant isolation ticket: never run headless (CLAUDE.md autonomy rule).
