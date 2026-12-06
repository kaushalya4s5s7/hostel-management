---
type: ticket
id: identity-and-access-09
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-05]
acs: [AC14]
---

# 09 Activity page over the audit log

## Steps
- `/o/[orgSlug]/activity` (`audit.view`): audit entries newest first, 20 per page (A5),
  filter by actor and action (allow-listed); inside `withTenant` so RLS also applies (AC14).
- Other roles: `FORBIDDEN` and no nav link. Empty state.

## Notes
- Pagination via the foundation `parsePagination`.
