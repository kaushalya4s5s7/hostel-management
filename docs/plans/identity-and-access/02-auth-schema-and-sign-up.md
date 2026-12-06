---
type: ticket
id: identity-and-access-02
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-01]
acs: [AC1, AC2, AC3]
---

# 02 Better Auth, sign-up, email verification, password policy

## Steps
- Add Better Auth (ADR-004) with the Drizzle adapter on our `pg` pool; its tables (`user`,
  `session`, `account`, `verification`, `two_factor`, `rate_limit`) as a committed migration
  (generate schema, never `drizzle-kit push`). Env `BETTER_AUTH_SECRET` (≥ 32 chars, required),
  `BETTER_AUTH_URL` (required in production). Route `src/app/api/auth/[...all]/route.ts`.
- Tables `memberships`, `membership_properties` (property_id uuid, no FK until feature 2),
  `platform_roles`, `invitations` per doc 04 §4.2.1; `organizations.is_demo`. Tenant tables get
  RLS enabled + forced + `tenant_isolation` policy; extend the catalogue test.
- `src/server/identity/password.ts`: `passwordSchema(hasMfa)` per ADR-004 (15/8, ≤ 128, printable
  + spaces, common-password blocklist shipped as a data file); enforced server-side in Better
  Auth hooks for sign-up and reset too (AC2).
- `signUpOwner` server action: user + organisation (slug from name, `-2`… on collision, unique
  constraint retry) + owner membership (`all_properties`) + `organization.created` audit, one
  transaction (AC1). Errors `EMAIL_TAKEN`, `WEAK_PASSWORD`, `VALIDATION_FAILED`.
- Email verification by 6-digit OTP (Better Auth email OTP plugin): 10 min, 3 attempts; sent via
  the Mailer. Unverified users can reach only `/verify-email` (AC3; fake clock for expiry).
- Pages `/sign-up`, `/verify-email` with the passphrase hint, length meter, show/hide, paste.

## Notes
- Read Better Auth docs for the installed version (Next.js integration, drizzle adapter,
  emailOTP plugin, database hooks) before writing; read node_modules/next/dist/docs for
  server actions and route handlers.
- Better Auth tables are global (no org_id); users can belong to several orgs (ADR-005).
- Email normalised to lowercase + trimmed everywhere.
