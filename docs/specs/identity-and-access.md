---
type: spec
feature: identity-and-access
status: approved
owner: human
approved_on: 2026-12-06
plan: docs/plans/identity-and-access/
adrs: [ADR-004, ADR-005, ADR-017, ADR-018, ADR-021]
requirements: [F1.4, F14.1, F14.2, N3, N4, N5, N7, N13, A1, A7, A8]
---

# Spec: identity-and-access

## Problem and why now
Nothing in the product can be used until people can get in as themselves, inside their own
organisation, with only the access their role allows. Owners need to sign up and bring in their
staff without sharing a login; a revoked warden must be out immediately; one organisation must
never see another's data (PRD §16 rates leakage Critical). Every later feature calls the
`authorize()` and `getCtx()` built here. We know it's done when an owner can sign up, verify,
enrol MFA, invite a warden who accepts and sees only the warden's navigation, revoke them and
watch their next request fail, and when the generated role × permission × scope tests pass.

## Scope
- In:
  - Owner sign-up creating an organisation; email verification by 6-digit code; sign-in and
    sign-out; password reset by email code; NIST password policy (A8).
  - TOTP MFA (enrol, challenge, backup codes) required for owner and admin; optional for others.
  - Sessions in Postgres, revocable; rate limits stored in the database.
  - Memberships with roles; staff invitations (single-use, hashed, expiring); accept; change
    role; revoke (ends sessions); switch active role; last-owner protection.
  - `getCtx()` (session → user → org from URL → membership → role → property scope) and
    `authorize()` over the full doc 03 §3.5 matrix, including the property-scope and ownership
    rules (the rules are complete here; the resources they guard arrive in later features).
  - Activity view over the organisation's audit log.
  - App shells: management sidebar (role-filtered) and mobile resident portal shell.
  - Email: one mail interface; captured mail + `/dev/mailbox` in development/test; Amazon SES in
    production.
  - Demo: seeded demo organisation with one account per role and one-click "Try as …" sign-in
    when `DEMO_MODE=true`; demo banner.
  - Platform admin granted by a command-line script.
- Out (explicitly):
  - Choosing specific properties for a member (`setMemberProperties`, the property picker in
    invitations): needs the properties of feature 2. Until then every staff membership has
    `all_properties = true`; the scope rule itself is built and tested here.
  - Resident invitations and onboarding (feature 3); the resident role exists, and a seeded demo
    resident can sign in to the portal shell.
  - Platform console, support access grants, subscriptions and trials (feature 13).
  - SSO, SMS OTP, passkeys.

## Behaviour (what, not how)

### Roles and routes
- Staff work under `/o/[orgSlug]/…`; residents under `/portal`. Public: `/`, `/sign-in`,
  `/sign-up`, `/verify-email`, `/forgot-password`, `/reset-password`, `/invite/[token]`.
- A signed-out visit to an app route redirects to `/sign-in?next=<path>` (only same-site paths
  are honoured afterwards). A signed-in user of exactly one organisation lands in it; of several,
  sees an organisation picker; a resident-only user lands in `/portal`.
- `/o/<slug>` for an organisation the user isn't an active member of → 404, identical to a
  slug that doesn't exist.

### Sign-up, verification, sign-in (doc 03 §3.3 identity)
- `signUpOwner(name, email, password, orgName)` creates the user, the organisation (slug from
  the name: lowercase ASCII, hyphens, `-2`, `-3`… on collision; not editable in Phase 1) and an
  active **owner** membership with all properties, and sends a verification code. Errors:
  `EMAIL_TAKEN`, `WEAK_PASSWORD`, `VALIDATION_FAILED`, `RATE_LIMITED`.
- An unverified user who signs in is taken to `/verify-email` and can reach nothing else. The
  code is 6 digits, valid 10 minutes, 3 attempts; "Send a new code" is rate limited.
- Sign-in failure shows one message for unknown email and wrong password. Five failures per
  account + IP in 15 minutes → `RATE_LIMITED` (HTTP 429, `Retry-After`). Counters live in the
  database, so they hold across compute instances.
- Password reset: request by email (same response whether or not the account exists); 6-digit
  code, 10 minutes, 3 attempts; a successful reset ends all of that user's sessions.
- **Password policy (A8, ADR-004):** 15+ characters, or 8+ for an account that has MFA or holds
  a role that requires it (owner, admin, platform roles); at most 128; any printable characters
  and spaces; no composition rules; rejected if on the common-password list (`WEAK_PASSWORD`,
  message says why). Forms show a passphrase hint, a live length meter, show/hide, and allow
  paste.

### MFA and sessions
- Owner and admin (outside the demo organisation, ADR-021) must enrol TOTP before reaching any
  `/o/…` page or server action: they are sent to `/account/security/setup` (QR code + manual
  key, confirm with a code, then shown 10 one-time backup codes). Afterwards every sign-in asks
  for a TOTP or backup code. Others may enrol voluntarily.
- `disableMfa` is refused with `MFA_REQUIRED` while the user holds an owner or admin
  membership in a non-demo organisation.
- Sessions: 7 days sliding; 12 hours absolute for users with an owner/admin/platform role.
  Cookie httpOnly, SameSite=Lax, Secure in production. No session cache: a deleted session row
  makes the very next request unauthenticated.
- Sign-out deletes the current session. Account security page lists the user's active sessions
  (device, last seen) and can end any of them.

### Staff (F14)
- `inviteStaff(email, role)` (`staff.manage`): owner may invite any staff role; admin may invite
  admin, warden, accountant, maintenance (`ROLE_NOT_ASSIGNABLE` otherwise). The resident role is
  not invitable here (feature 3). `ALREADY_MEMBER` if the email already has an active
  membership with that role in this org. Sends an email with a link valid 7 days; the token is
  stored only as a hash. Pending invitations are listed and can be revoked or re-sent
  (re-sending issues a new token and invalidates the old).
- `/invite/[token]`: shows organisation and role. A new person sets name and password; an
  existing account signs in first (with the invited email) and then accepts. Acceptance creates
  the membership, marks the email verified and invalidates the token. Errors: `INVITE_INVALID`,
  `INVITE_EXPIRED`, `INVITE_USED`; signed in as a different email → `INVITE_EMAIL_MISMATCH`.
- `changeMemberRole(membershipId, role)` and `revokeMember(membershipId, reason)`
  (`staff.manage`): admin cannot change or revoke an owner; an org always keeps ≥ 1 active owner
  (`LAST_OWNER`). Revoking deletes **all** sessions of that user (ADR-021); their other
  organisations keep working after they sign in again. Revoked members stay listed as revoked.
- `switchActiveRole(membershipId)`: a user holding several roles in one org picks which one is
  active; navigation and permissions follow the active role.
- Staff page: members (name, email, role, status, MFA on/off, last active) and pending
  invitations. Activity page (`audit.view`): the org's audit entries, newest first, paginated
  (A5), filterable by actor and action.

### Shells
- Management sidebar shows only built sections the active role may use: Overview (placeholder
  with next steps), Staff and Activity (owner/admin), Account security (everyone). Later
  sections appear with their features; nothing is shown disabled. Collapses to a menu button
  below 768 px. Header: organisation name, active role (switcher if several), user menu.
- Resident portal: mobile-first bottom navigation with Home ("Your hostel will appear here")
  and Profile/security.

### Email
- Messages: verification code, password-reset code, staff invitation. In development and test
  mail is captured and readable at `/dev/mailbox` (404 when `APP_ENV=production`). In production
  mail goes through Amazon SES from `MAIL_FROM`. Mail to the demo organisation's invitations is
  captured, never sent. No code or token appears in logs.

### Demo (A1, ADR-017, ADR-021)
- `pnpm db:seed-demo` creates (idempotently) the organisation "Demo Hostels" (`is_demo`) with
  accounts for owner, admin, warden, accountant, maintenance and resident.
- With `DEMO_MODE=true`, `/sign-in` shows "Try the demo as: Owner · Admin · Warden · Accountant
  · Maintenance · Resident"; one click signs in as that account. Demo accounts cannot change
  email or password. Every page of the demo organisation shows a "Demo data" banner.

### Platform admin
- `pnpm platform:grant <email> platform_admin|support_operator` grants a platform role to an
  existing, verified user; idempotent; unknown email → non-zero exit with a message.

### Audit
- Audited (in the same transaction): organisation created, invitation created/re-sent/revoked/
  accepted, member role changed, member revoked, active role switched, MFA enabled/disabled,
  sessions ended by the user. Sign-in, sign-out, failures and resets are log lines with reason
  codes (no email address, code or token).

## Acceptance criteria
- AC1: Given valid input, `signUpOwner` creates one user, one organisation with a slug derived
  from its name (`Sunrise PG` → `sunrise-pg`, then `sunrise-pg-2` for a second), one active
  owner membership with all properties, and one `organization.created` audit row, all in one
  transaction; a failure part-way leaves none of them; an existing email → `EMAIL_TAKEN`.
- AC2: `passwordSchema`: single-factor 14 characters rejected and 15 accepted; MFA-protected 7
  rejected and 8 accepted; 128 accepted and 129 rejected; spaces and non-ASCII printable
  characters accepted; a password on the common list rejected with `WEAK_PASSWORD`; the same
  rules are enforced by the server for sign-up, invitation acceptance and reset, whatever the
  client sends.
- AC3: An unverified user who signs in can reach only `/verify-email`; a correct code verifies
  the email; a wrong code three times invalidates it; a code older than 10 minutes is rejected
  (fake clock).
- AC4: Sign-in with an unknown email and with a wrong password give the same response; the
  sixth failed attempt for one account + IP within 15 minutes returns 429 with `Retry-After`,
  and the counter is stored in the database (a second app process sees it).
- AC5: Password reset: an unknown email gets the same response as a known one; a valid code
  sets the new password (policy applied) and deletes every session of that user; a wrong code
  three times invalidates it; an expired code is rejected.
- AC6: An owner or admin without TOTP is redirected from every `/o/…` page to the setup page,
  and their server actions return `MFA_REQUIRED`; after enrolment, sign-in requires a valid TOTP
  or an unused backup code (a used backup code fails); `disableMfa` returns `MFA_REQUIRED` for
  them, and succeeds for a warden.
- AC7: The session cookie is httpOnly and SameSite=Lax (Secure when `APP_ENV=production`);
  deleting a session row makes the next request with that cookie unauthenticated; a privileged
  user's session ends 12 hours after sign-in, others slide to 7 days (fake clock).
- AC8: `getCtx`: no session → redirect to `/sign-in?next=…` (pages) or `UNAUTHENTICATED`
  (actions, routes); an org slug where the user has no active membership → 404, byte-identical
  to an unknown slug; an off-site `next` value is ignored.
- AC9: `authorize()` matches doc 03 §3.5 for every Phase 1 role × permission (generated test,
  one case per cell); property scope: `all_properties` allows any property, an explicit list
  allows only those, an empty list denies; a resource in another organisation or outside scope
  → `NOT_FOUND`; a visible resource without the permission → `FORBIDDEN`; ◐ ownership rules
  (resident ⇢ own, maintenance ⇢ assigned) are honoured.
- AC10: `inviteStaff`: owner can invite every staff role; admin inviting `owner` →
  `ROLE_NOT_ASSIGNABLE`; warden, accountant, maintenance → `FORBIDDEN`; inviting an active
  member with the same role → `ALREADY_MEMBER`; the stored token is a hash (the raw token never
  appears in the database); re-sending invalidates the previous link.
- AC11: `acceptInvitation`: a new user gets a verified account and an active membership; an
  existing user signed in with the invited email gets the membership added; a used token →
  `INVITE_USED`, an expired one (7 days, fake clock) → `INVITE_EXPIRED`, an unknown one →
  `INVITE_INVALID`, a different signed-in email → `INVITE_EMAIL_MISMATCH`; two concurrent
  acceptances of one token create exactly one membership.
- AC12: `changeMemberRole`/`revokeMember`: admin acting on an owner → `FORBIDDEN`; removing or
  demoting the last active owner → `LAST_OWNER`; `revokeMember` requires a reason, marks the
  membership revoked, deletes all of that user's sessions, and that user's next request is
  unauthenticated; both write an audit row.
- AC13: `switchActiveRole` changes the active role for that user's subsequent requests; a
  membership id that isn't the user's own → `NOT_FOUND`.
- AC14: Activity page: owner and admin see the org's audit entries newest first, 20 per page,
  filterable by actor and action, never another organisation's; warden, accountant,
  maintenance → `FORBIDDEN` (and no Activity link in their navigation).
- AC15: Tenant isolation: `memberships`, `membership_properties` and `invitations` have RLS
  enabled and forced (catalogue test); a user of org A calling every action in this feature
  with org B's ids gets `NOT_FOUND` and no change in org B.
- AC16: Navigation per role: owner/admin see Overview, Staff, Activity, Account security;
  warden, accountant and maintenance see Overview and Account security; a resident lands in the
  portal shell; a resident visiting `/o/<slug>` gets 404.
- AC17: Mail: in development/test each message (verification, reset, invitation) is captured
  and visible at `/dev/mailbox`; `/dev/mailbox` returns 404 when `APP_ENV=production`; the
  production backend calls SES with `MAIL_FROM`; demo-organisation invitations are captured,
  never sent; no code or token appears in any log line.
- AC18: Demo: `db:seed-demo` run twice leaves one demo organisation with six accounts; with
  `DEMO_MODE=true` each "Try as" button signs in as that role with one click and lands on its
  home, the demo owner and admin are not asked for MFA, and every demo page shows the "Demo
  data" banner; with `DEMO_MODE=false` the buttons are absent and the demo sign-in route
  returns 404; demo accounts get `FORBIDDEN` on change-email/password.
- AC19: `platform:grant` grants a platform role to an existing verified user, is idempotent,
  and exits non-zero for an unknown email.
- AC20: Every mutation listed under Audit writes exactly one audit row in its transaction with
  actor, org, action, entity, reason (where required) and request id; no audit row contains a
  password, code, token or TOTP secret.
- AC21: UI (N13): sign-up, sign-in, verify, reset, invitation, staff and security pages pass axe
  (no serious/critical) in light and dark at 320 px and 1280 px; are fully keyboard operable;
  show field errors inline and keep entered values (except passwords) after a failure; the
  submit button is disabled while pending (one request per double click).
- AC22: End-to-end (Playwright): owner signs up → verifies via `/dev/mailbox` → enrols TOTP →
  invites a warden → warden accepts and sees warden navigation → owner revokes the warden → the
  warden's next navigation lands on `/sign-in`.

## Edge cases and failure modes
- Email case and whitespace: `A@X.com ` and `a@x.com` are the same account.
- Double click on any form: one request (disabled button); a retried acceptance is safe (AC11).
- Sign-up race for the same org name: unique slug constraint; the loser gets the next suffix.
- Race on the last two owners demoting each other: serialised so at least one owner remains.
- Invitation for an email whose user is revoked in this org: allowed (re-invites them).
- Session deleted mid-form: the action returns `UNAUTHENTICATED`; the page sends to sign-in and
  returns afterwards.
- SES unavailable: sign-up still succeeds; "Send a new code" works later; failure logged with
  a reason code.
- `next` parameter pointing off-site or to `//evil.com`: ignored.
- Timezones: expiry checks use the `Clock`, all instants UTC.
- A user belonging to org A and org B: switching URL slug switches org; RLS context follows the
  URL org only.

## Non-functional
- Latency: `getCtx()` ≤ 2 indexed queries; p95 page < 2 s (N1).
- Limits: login 5/15 min per account+IP; OTP 6 digits, 10 min, 3 attempts; invitation 7 days;
  sessions 7 days sliding / 12 h privileged (doc 02 §2.8).
- New env: `BETTER_AUTH_SECRET` (≥ 32 chars, required), `BETTER_AUTH_URL` (required in
  production), `MAIL_BACKEND` (`capture` | `ses`, default `capture`; `ses` required in
  production), `MAIL_FROM` (required when `ses`), `DEMO_MODE` (default `false`). Production
  secrets come from Secrets Manager.
- Accessibility: WCAG 2.2 AA; 320 px; keyboard; focus moves to the first error on failure.
- Observability: log lines with reason codes `auth.sign_in_failed`, `auth.rate_limited`,
  `auth.mfa_required`, `auth.session_revoked`, `mail.send_failed`; never an email, code, token
  or secret.

## Decisions
- ADR-021 (new): identity details settled in grilling on 2026-12-06: mail delivery and dev
  mailbox, verification before access, demo-org MFA exemption, revocation ends all of a user's
  sessions, open sign-up, generated slugs, platform admin by script.
- doc 03 §3.3 updated: `revokeMember` ends all of the user's sessions; `INVITE_EMAIL_MISMATCH`
  added; `setMemberProperties` moves to feature 2.
