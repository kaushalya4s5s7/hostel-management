---
type: ticket
id: identity-and-access-08
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-07]
acs: [AC12, AC13]
---

# 08 Change role, revoke member, switch active role

## Steps
- `changeMemberRole`, `revokeMember(reason)` (`staff.manage`): admin acting on an owner →
  `FORBIDDEN`; last active owner protected under concurrency (lock the org's owner rows) →
  `LAST_OWNER`; revoke deletes all of the user's sessions; next request unauthenticated (AC12).
- `switchActiveRole(membershipId)`: own memberships only, else `NOT_FOUND` (AC13).
- Staff page actions with confirmation dialog and reason field. Audit rows.

## Notes
- Log `auth.session_revoked`.
