---
type: ticket
id: identity-and-access-03
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-02]
acs: [AC4, AC5, AC7]
---

# 03 Sign-in, sign-out, rate limits, sessions, password reset

## Steps
- `/sign-in` page: email + password; one message for unknown email and wrong password (AC4).
- Rate limits stored in the database (`rateLimit.storage = "database"`): 5 failed sign-ins per
  15 min per account + IP → 429 with `Retry-After` (AC4; test reads the counter from a second
  client/pool to prove it is not in memory).
- Sessions: database, cookie cache off; 7 days sliding; 12 h absolute for users holding an
  owner/admin/platform role (enforced in a session hook/`getSession` check with the Clock).
  Cookie httpOnly, SameSite=Lax, Secure when `APP_ENV=production` (AC7).
- Sign-out deletes the session. Account security page lists the user's sessions and can end any.
- Password reset by email OTP: `/forgot-password`, `/reset-password`; same response for unknown
  email; 10 min, 3 attempts; success applies `passwordSchema` and deletes all of the user's
  sessions (AC5).
- `proxy.ts`: signed-out visit to an app route → `/sign-in?next=<path>` (cookie presence only).

## Notes
- Log reason codes `auth.sign_in_failed`, `auth.rate_limited` (no email in logs).
