---
type: ticket
id: identity-and-access-07
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-01, identity-and-access-04]
acs: [AC2, AC10, AC11]
---

# 07 Invite staff and accept invitations

## Steps
- `inviteStaff(email, role)` (`staff.manage`): role ceiling (admin ≤ admin) →
  `ROLE_NOT_ASSIGNABLE`; `ALREADY_MEMBER`; token = 32 random bytes, stored as SHA-256 hash,
  expires in 7 days (Clock); email with link; re-send issues a new token and invalidates the
  old; revoke pending invitation. Audit each (AC10).
- `/invite/[token]`: shows org and role; new person sets name + password (policy by role, enforced server-side whatever the client sends: AC2) →
  verified account + membership; existing account must be signed in as the invited email →
  membership added; `INVITE_INVALID`, `INVITE_EXPIRED`, `INVITE_USED`,
  `INVITE_EMAIL_MISMATCH`. Concurrent acceptance creates exactly one membership (row lock or
  conditional update on `accepted_at IS NULL`) (AC11).
- Staff page: members + pending invitations, invite form (role select).

## Notes
- Demo org invitations are captured, never sent (ticket 01 flag).
