---
type: ticket
id: identity-and-access-08
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-07]
acs: [AC12, AC13, AC16]
---

# 08 Change role, revoke member, switch active role

## Steps
- `changeMemberRole`, `revokeMember(reason)` (`staff.manage`): admin acting on an owner →
  `FORBIDDEN`; last active owner protected under concurrency (lock the org's owner rows) →
  `LAST_OWNER`; revoke deletes all of the user's sessions; next request unauthenticated (AC12).
- `switchActiveRole(membershipId)`: own memberships only, else `NOT_FOUND` (AC13).
- Staff page actions with confirmation dialog and reason field. Audit rows.
- Header role switcher (spec Shells: "switcher if several"): next to the role line in
  `src/components/shell/management-frame.tsx`, listing `ctx.memberships`; calls
  `switchActiveRole`; keyboard and axe tested (review of identity-and-access-05).
- Promotion to owner/admin caps that user's sessions (`absolute_expires_at`) or ends them
  (review of identity-and-access-03, B3).
- Leftovers from tickets 03/05 built in parallel: one sign-out button (merge
  `src/components/auth/sign-out-button.tsx` and `src/components/shell/sign-out-button.tsx` +
  `use-sign-out.ts`; keep the `?notice=signed-out` behaviour); the mobile menu closes when the
  current page's link is chosen; the shell sign-out e2e replays the old cookie and expects
  `/sign-in`; axe also with the user menu open and on `/portal/profile`.

## Notes
- Log `auth.session_revoked`.
