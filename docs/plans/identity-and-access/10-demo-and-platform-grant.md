---
type: ticket
id: identity-and-access-10
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-06, identity-and-access-05]
acs: [AC18, AC19]
---

# 10 Demo organisation, one-click demo sign-in, platform:grant

## Steps
- `pnpm db:seed-demo` (idempotent): "Demo Hostels" (`is_demo`) + owner, admin, warden,
  accountant, maintenance, resident accounts (verified, random unusable passwords).
- `DEMO_MODE` env (default false). `/sign-in` shows "Try the demo as …" buttons; a route or
  action signs in as that demo account (Better Auth server-side session creation) only when
  `DEMO_MODE=true`, else 404. Demo owner/admin exempt from MFA; demo accounts `FORBIDDEN` on
  change email/password; "Demo data" banner in every demo-org page (AC18).
- `pnpm platform:grant <email> <role>`: existing verified user only; idempotent; non-zero exit
  for unknown email (AC19).

## Notes
- Rate-limit the demo sign-in endpoint like sign-in.
