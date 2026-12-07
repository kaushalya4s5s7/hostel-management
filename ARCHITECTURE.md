# ARCHITECTURE.md

A codemap: where things live, which way dependencies point, and where to change what. The
reasoning is in `docs/design/` and the ADRs; this file only says **where**. It lists what
exists **now**; each feature adds its rows in the same commit. The target layout is
doc 09 §9.3 (`docs/roadmap/09-implementation-plan.md`).

## Request path (target, doc 04 §4.4)

```
Browser ─► Amplify CloudFront + WAF ─► proxy.ts (cookie presence, request id; no I/O)
        ─► page / server action / route handler   (thin: parse with Zod, call one service)
        ─► src/server/<module> service            (authorize() → withTenant transaction:
                                                    RLS set_config + scoped queries + audit + outbox)
        ─► PostgreSQL 16 (constraints encode invariants) · S3 · SES · payment provider
```

## Codemap (current)

| Path | Owns |
|---|---|
| `src/app/` | App Router entry: root `layout.tsx` (fonts, `lang="en-IN"`, skip link, theme provider with the CSP nonce, toaster), public landing `page.tsx`, CSP-clean `not-found.tsx`, `globals.css` (design tokens, light/dark, bed-state colours; text contrast checked by `tests/ui/design-tokens.test.ts`) |
| `src/components/ui/` | shadcn/ui primitives (button, input, label, card, badge, skeleton, dialog) sized for 44 px touch targets; `toast.tsx` (Radix Toast, `toast()`) |
| `src/components/` | Shared UI: `bed-state-badge.tsx` (label + colour + icon), `theme/` (provider, switch), `landing/` (the public `/` page: `landing.css` palette and motion scoped to `.landing`, `fonts.ts` (Instrument Sans/Serif via next/font), server sections in `hero.tsx`, `showcase.tsx`, `sections.tsx`, `site-footer.tsx`; client only for `site-header.tsx`, `showcase-tabs.tsx`, `accordion.tsx`, `reveal-on-scroll.tsx`; photos in `public/landing/`, credits in `docs/design/landing-credits.md`; palette contrast checked by `tests/ui/landing-palette.test.ts`) |
| `e2e/`, `playwright.config.ts` | Playwright against a production build as `app_rw`: axe light/dark at 320/1280 px, keyboard, theme, CSP, HTTP headers, `/dev/mailbox` (plus a second server started with `APP_ENV=production` for its 404), app shells per role (`shells.spec.ts`), member management and role switcher (`members.spec.ts`), the demo (`demo.spec.ts`: a second server with `DEMO_MODE=true` on port `E2E_PORT + 2` after the seed script); the accessibility pass of the identity pages (`accessibility.spec.ts`: axe light/dark at 320/1280 px, keyboard, inline errors, one request per double click) and the end-to-end journey sign-up → TOTP → invite → accept → revoke (`journey.spec.ts`); `e2e/support/accounts.ts` (verified owner sign-up including TOTP enrolment, `enterTotp()` for the sign-in's second step, `clientContext()`: one rate-limit bucket per browser context) |
| `src/proxy.ts` | Runs before every page, route and 404: `X-Request-ID`, per-request CSP nonce, security headers, the requested path for getCtx's sign-in redirect, the client address (`x-hm-client-ip` from the edge's `x-forwarded-for` entry, always overwritten), and a signed-out visit to `/o`, `/orgs`, `/portal`, `/account` → `/sign-in?next=` (cookie presence only; no I/O) |
| `src/lib/client-ip.ts`, `src/lib/auth-paths.ts`, `src/lib/device.ts` | Client address from `x-forwarded-for` (`TRUSTED_PROXY_HOPS`); `requiresSignIn` and the session cookie names; user-agent label |
| `src/lib/security-headers.ts` | CSP and the other security headers; HSTS only when `APP_ENV=production` |
| `next.config.ts` | Cache Components and partial prefetching off (ADR-019); no `X-Powered-By` |
| `src/instrumentation.ts` | Server start-up hook; on Node.js calls `src/server/startup.ts` (env check, exit on failure) |
| `src/app/api/health/` | `GET /api/health`: liveness, no dependency checks |
| `src/app/api/ready/` | `GET /api/ready`: 200/503 from `src/server/health/readiness.ts` |
| `src/server/db/` | Drizzle schema (`schema.ts`: organisations, audit, captured mail, Better Auth's global tables (+ relations for its session ⋈ user join), memberships/scopes/invitations behind RLS, platform roles; no local imports, the drift check compiles a copy), pooled client (`client.ts`), `withTenant()` and `withUser()` (read-only, the user's own memberships across organisations; `tenant.ts`), `checkDatabase()` (`health.ts`) |
| `src/server/db/tls.ts`, `rds-ca.ts` | `sslmode=verify-full` → TLS verified against the pinned Amazon RDS roots (app, migrations, bootstrap); production refuses anything weaker (env schema) |
| `amplify.yml`, `scripts/smoke.sh` | Amplify build (secrets from Secrets Manager, migrate, build) and the deployed-environment smoke test (AC18) |
| `src/server/mail/` | `sendMail()` (never throws; logs `mail.send_failed` without address, code or token), `capture` backend (global `captured_mail` table) and `ses` backend (SESv2 `SendEmail` from `MAIL_FROM`), templates; demo-organisation mail is always captured |
| `src/app/dev/mailbox/` | `/dev/mailbox`: captured mail, newest first; 404 when `APP_ENV=production` |
| `src/server/identity/` | Identity (ADR-004/021): `auth.ts` (Better Auth on the shared pool: email + password, email codes for verification/reset only, TOTP two-factor plugin (10 encrypted backup codes, lockout, TOTP replay refused, trust-device ignored, `MFA_REQUIRED` on disable for required roles), database rate limits, password-policy hook, own sign-up endpoints off), `sign-up.ts` (`signUpOwner`: user + credential + organisation + owner membership + audit in one `withTenant` transaction), `password.ts` (`passwordSchema`/`checkPassword`, `common-passwords.json` blocklist), `slug.ts`, `mfa.ts` (`mfaRequiredCondition`: platform role or owner/admin in a non-demo organisation, used by getCtx; `mfaStatus`/`userHasMfa`; `recordMfaChange`: `mfa.enabled`/`mfa.disabled` audited once per active organisation of the user), `totp-setup.ts` (server-side QR SVG + manual key from the `otpauth://` URI, issuer "Hostel Management"), `pending-verification.ts` (page-scoped email cookies for verify/reset), `throttle.ts` (account-level limits in `auth_throttles`: failed sign-ins per account + IP, sign-ups per IP), `privileged.ts` (12 h session cap: owner/admin anywhere or a platform role, read through `withUser`; `capPrivilegedSessions` for a mid-session promotion), `sessions.ts` (current session, list/end the user's sessions (an ended session is audited `session.ended` in each of the user's organisations, the delete in the first one's transaction), request client IP), `http.ts` (`Retry-After` on every 429), `permissions.ts` (doc 03 §3.5 matrix as data, `assignableRoles`, platform permissions), `authorize.ts` (`authorize(ctx, permission, resource?)`: matrix + property scope + ownership → `NOT_FOUND`/`FORBIDDEN`), `ctx.ts` (`resolveCtx`/`loadCtx`: session → organisation by slug → membership → role → property scope; `mfa-required` for an unenrolled owner/admin; `resolvePortalCtx`: the resident membership's organisation), `get-ctx.ts` (`getCtx` for actions/routes, `getPageCtx`/`getPortalCtx`/`getPageMember`/`getPageUser` for pages; React `cache()` per request), `memberships.ts` (`userMemberships`, `landingPath`, `setActiveMembership`), `members.ts` (`changeMemberRole`/`revokeMember` under `staff.manage`: one `FOR UPDATE` over the org's active owner rows + caller + target serialises changes → `LAST_OWNER`; revoke deletes all the user's sessions; `switchActiveRole` stores the session's active membership; each audited), `invitations.ts` (`inviteStaff`/`resendInvitation`/`revokeInvitation`/`listStaff` under `staff.manage` (one pending invitation per org + email + role: partial unique index, a concurrent duplicate re-sends); `readInvitation`/`acceptInvitation` by token: claim by conditional update, new verified account or existing signed-in account, membership upsert, audit, privileged session cap), `invitation-token.ts` (`<orgId>.<32 random bytes>` tokens, SHA-256 hash stored; ADR-021 amendment), `demo.ts` (the demo organisation "Demo Hostels": `seedDemo` (idempotent, one `withTenant`, restores memberships, random unusable passwords, TOTP off, refuses real orgs/accounts), `isDemoAccount` (every membership in a demo org), `findDemoAccount` (the one-click sign-in opens only a seeded-state account)), `platform-grant.ts` (`grantPlatformRole`: verified, non-demo account; idempotent; caps sessions); in `auth.ts` the `/demo/sign-in` endpoint (DEMO_MODE, else 404) and `DEMO_REFUSED_PATHS` (FORBIDDEN for demo accounts); app code imports only `index.ts` (dependency rule) |
| `src/app/api/auth/[...all]/` | Better Auth's routes under `/api/auth/*` |
| `src/app/(auth)/` | Account pages: `/sign-up` (server action → `signUpOwner`, limited per IP), `/verify-email`, `/sign-in` (no referrer, noindex: `next` may carry an invitation link), `/forgot-password`, `/reset-password` (forms call Better Auth's rate-limited routes from the browser, never a server action: retro R17), `/account/security` (two-step sign-in on/off, sessions list, end a session, sign out), `/account/security/setup` (TOTP enrolment: password → QR + key → confirm → backup codes once; getCtx sends unenrolled owners/admins here), `/invite/[token]` (organisation and role; new person sets name + password, existing account accepts while signed in; no referrer, noindex) |
| `src/components/auth/` | Account forms: sign-up, verify email, sign-in, forgot/reset password, the one sign-out button + `use-sign-out.ts` (Better Auth `/api/auth/sign-out`, then `/sign-in?notice=signed-out`), `PasswordField` (hint, length meter, show/hide), `mfa-setup.tsx` (enrolment steps), `disable-mfa-form.tsx`, the sign-in form's TOTP / backup-code step, `auth-api.ts` (browser calls to `/api/auth/*`) |
| `src/app/o/[orgSlug]/` | The management shell (`layout.tsx`: `getPageCtx` + `getPageUser`, sidebar filtered by `roleAllows`) and its pages: Overview (next steps), `actions.ts` (`switchActiveRole`), `staff/` (members with change-role/revoke dialogs, pending invitations with re-send/revoke, invite form; 404 without `staff.manage` like the other sections), `activity/` placeholder (owner/admin, else 404; ticket 09 replaces it); 404 for non-members and residents, identical to an unknown slug. Every page calls `getPageCtx` itself (layouts don't re-render on navigation) |
| `src/app/orgs/`, `src/app/portal/` | Landing after sign-in: `/orgs` forwards a one-organisation user (or a resident-only user to `/portal`), otherwise the organisation picker; `/portal` the resident portal shell (`layout.tsx`: `getPortalCtx`, bottom navigation), Home placeholder and `profile/` (name, email, account security, theme, sign-out) |
| `src/app/o/[orgSlug]/properties/` | Properties: list with totals (`?archived=1`), `new`, and per property `[propertyId]` (occupancy board, filters in the URL), `rooms`, `structure`, `settings` (policies, archive); `actions.ts` (one server action per service write), `page-guard.ts` (`NOT_FOUND` → 404, `FORBIDDEN` → 403 inside the shell) |
| `src/components/inventory/` | Property forms and dialogs (`property-form`, `structure-forms`, `rooms-forms`, `bed-condition`, `archive-property`), `property-header` (tabs), `form-kit` (field errors, focus, selects) |
| `src/lib/bed-state.ts`, `bed-codes.ts`, `money.ts` | `bedState` (the one derivation of the shown state), default bed codes, rupees ↔ paise |
| `src/components/staff/`, `src/components/invitations/` | Staff page forms (invite with role select, re-send/revoke buttons, `member-actions.tsx`: change-role and revoke confirmation dialogs) and the invitation acceptance form |
| `src/components/shell/demo-banner.tsx`, `src/components/auth/demo-sign-in.tsx` | "Demo data" banner (management shell and portal, demo organisation only); "Try the demo as …" buttons on `/sign-in` when `DEMO_MODE=true` |
| `src/components/shell/` | App shells: `nav-items.ts` (sections and the permission each needs, `managementNav`, `PORTAL_NAV`, `isCurrent`), `management-frame.tsx` (header, sidebar, mobile menu disclosure), `portal-nav.tsx`, `user-menu.tsx` (Radix dropdown), `role-switcher.tsx` (header role menu when the user has several roles here) |
| `src/lib/roles.ts` | Organisation and platform roles, membership statuses (the schema's check constraints are pinned to these by `schema.test.ts`) |
| `src/server/inventory/` | Properties and inventory (F1, F2): `common.ts` (`loadProperty`/`loadBed` authorise + scope + load, `assertPropertyWritable`: archived property → `INVALID_TRANSITION`, locks the property `FOR SHARE` so a write never interleaves with `archiveProperty`'s `FOR UPDATE`; `uniqueViolation` maps constraint names to `*_TAKEN` outside the failed transaction), `properties.ts` (create/update/archive/get/list with `countBeds` in one aggregate), `structure.ts` (blocks, floors), `rooms.ts` (room types, rate cards + `currentRate` in the property's time zone, `createRoom` with beds in one transaction, `addBeds`, `archiveBed`, `listRooms`), `conditions.ts` (`setBedCondition`, `bedAllocatable(tx, bedId)` for feature 4), `board.ts` (`boardFor`: block → floor → room → beds, summary from the beds it returns), `counts.ts`, `stays.ts` (`staysByBed`: empty until feature 4); app code imports only `index.ts`; the property scope of a staff member is `setMemberProperties` in identity |
| `src/server/residents/` | Residents (F4; track A): `common.ts` (`loadResident` staff + scope, `loadResidentOwnOrStaff` for the ◐ own cells, `authorizeStaff`: an "own" grant is `FORBIDDEN` for staff services), `residents.ts` (create/update/list/get with timeline; phone to E.164, only the ID's last 4 kept; scope through `preferred_property_id`), `duplicates.ts` (phone, email, name + ID last 4, org only → `PossibleDuplicateError`), `documents.ts` (`requestUpload`/`confirmUpload` with magic numbers, `listDocuments`, `authorizeDownload` → presigned GET, `document.viewed` for ID proofs), `verification.ts` (`setVerificationStatus`, owner/admin), `invite.ts` (`inviteResident` on the `invitations` table, re-send re-issues), `onboarding.ts` (the resident's own record, three-step resumable wizard, own profile), `demo.ts` (demo property, 30 beds and 8 residents; direct inserts under `withTenant`, idempotent); app code imports only `index.ts` |
| `src/server/subscriptions/` | Plans, subscriptions and quotas (F17.1; track B): `status.ts` (pure `effectiveStatus`: trialing/active/grace/read_only/closed from the stored row, the Clock and `GRACE_DAYS`), `service.ts` (`subscriptionFor`, `usage`, `planOverview`, `createTrialSubscription`, `ensureDemoSubscription`), `quota.ts` (`assertQuota`: locks the subscription row `FOR UPDATE`, counts in the same transaction → `PLAN_LIMIT_PROPERTIES`/`PLAN_LIMIT_BEDS`; called last in `createProperty`/`createRoom`/`addBeds`). Read-only mode lives in `src/server/identity/authorize.ts` (`PERMISSION_KIND` in `permissions.ts` classifies every permission; a write on `read_only`/`closed` → `ORG_READ_ONLY`); `getCtx` folds the subscription into its one membership query |
| `src/server/platform/` | The platform console's services (F17.1; `platform.manage`): `listOrganisations` (one `withTenant` per listed organisation), `changePlan` (`PLAN_BELOW_USAGE`), `extendTrial`, `recordRenewal`, `setSubscriptionStatus`; each locks the target subscription and audits in the target organisation (actor = the platform user, role = the platform role). `src/server/identity/platform.ts`: `PlatformCtx`, `authorizePlatform`; pages under `/platform` use `getPlatformPageCtx` (404 without a platform role) |
| `src/server/support/` | Support (F17.2, F17.3): `cases.ts` (`openCase`/`replyToCase`/`listCases`/`getCase` under `support.open`, a read permission so a lapsed organisation can still ask for help; platform side `listPlatformCases`/`getPlatformCase`/`platformReply`/`setCaseStatus` under `support.case`, always inside the target organisation's `withTenant`; message bodies are never audited), `access.ts` (`grantSupportAccess`/`revokeSupportAccess`/`listActiveGrants` under `org.owner`; `recordSupportAccess` audits `support.accessed` at most once an hour per grant, row locked). `resolveCtx` gives an operator with an active grant a read-only support context (`ctx.support`; `authorize()` admits only `SUPPORT_VIEW_PERMISSIONS`, never identity documents, exports or writes). Pages: `/o/[orgSlug]/plan`, `/support`, `/support/access`, `/platform`, `/platform/support` |
| `src/server/files/` | Private file storage (ADR-011): `FileStorage` (`types.ts`), `s3.ts` (presigned POST with key/type/size conditions, 60 s presigned GET as attachment, ranged GetObject for the magic-number read), `local.ts` (dev/test: `.storage/` + signed expiring tokens), `keys.ts` (`org/<orgId>/<uuid>`, never a file name), `magic.ts` (PDF/JPEG/PNG/WebP leading bytes), `index.ts` (`getStorage`, `getLocalStorage`: `null` in production) |
| `src/app/o/[orgSlug]/residents/` | Residents section (`resident.view`; maintenance gets 404): list (search, onboarding/verification filters, 20 per page), `new`, `[residentId]` (profile form with duplicate review, portal invitation, documents panel, timeline) and `actions.ts` |
| `src/app/portal/onboarding/`, `src/app/portal/profile/` | The resident's registration wizard (resumes at the first unfinished step) and own-profile edit (phone, emergency contact), through `getPortalCtx` |
| `src/app/api/documents/[documentId]/`, `src/app/api/dev-storage/` | `GET /api/documents/:id?org=<slug>`: `authorize()`, then 302 to a 60 s presigned URL (every refusal, signed out included, is the same 404); `/api/dev-storage/upload` and `/download` stand in for presigned POST/GET with the local backend (404 in production) |
| `src/components/residents/` | `resident-form`, `documents-panel`, `upload-control` (browser type/size check, presigned POST, confirm), `invite-resident`, `onboarding-wizard`, `own-profile-form` |
| `src/server/maintenance/` | Maintenance (F12, F14; feature 8): `common.ts` (`loadTicket`: permission, row lock, ◐ ownership → `NOT_FOUND`), `tickets.ts` (create for staff, maintenance and residents with idempotency key; queue, detail), `workflow.ts` (one transition table; assign, priority, start/resolve, close, confirm, reopen; retry-safe), `assignees.ts` (eligibility on `tx`), `emergency.ts` (`emergency_routed` event in the transaction, mail after commit; KD70), `photos.ts` (JPEG/PNG/WebP on `src/server/files`), `tasks.ts`, `demo.ts`; app code imports only `index.ts` |
| `src/app/o/[orgSlug]/maintenance/`, `src/app/portal/complaints/` | Maintenance section (`ticket.view`; accountant gets 404): queue with filters, `?view=mine` (My work, with tasks), `new`, `[ticketId]` (actions, photos, timeline), `tasks`, `tasks/new`; the resident's complaints list, new form and detail |
| `src/app/api/ticket-photos/[documentId]/` | `GET /api/ticket-photos/:id?org=<slug>`: `authorize(ticket.view)` on the ticket, then 302 to a 60 s presigned URL; every refusal is the same 404 |
| `src/components/maintenance/` | `ticket-form`, `ticket-actions`, `photos-panel`, `complaint-form`, `complaint-actions`, `task-form`, `task-buttons`, `tabs`, `badges` |
| `src/server/audit/record.ts` | `recordAudit(tx, entry)`: one redacted audit row in the caller's tenant transaction |
| `src/server/audit/actions.ts`, `activity-query.ts`, `activity.ts` | The catalogue of audited actions (labels + the activity filter's allow-list), `parseActivityQuery` (page, actor, action → `VALIDATION_FAILED`), `listActivity` (`audit.view`; newest first by `created_at`, `id`; 20 per page; actors named only through this organisation's memberships; inside `withTenant`) for `/o/[orgSlug]/activity` |
| `src/server/request-context.ts` | `currentRequestId()` for logs and audit (null outside a request) |
| `src/server/health/` | Readiness service: every dependency `/api/ready` reports on |
| `drizzle/` | Committed migrations, generated from `src/server/db/schema.ts`; never edited once applied |
| `compose.yaml`, `scripts/db/` | Local Postgres 16 (port 5433, databases `hostel` and `hostel_test`), role bootstrap (`bootstrap.ts`), drift check, DB ping |
| `src/server/env.ts` | The one validated configuration module (Zod); `.env.example` lists its keys plus the tooling variables (a test scans the code) |
| `src/server/errors.ts` | `Result<T>`, error codes → HTTP status, `AppError`, `action()` and `route()` wrappers |
| `src/server/logger.ts` | pino JSON lines through `redact()` (objects and child bindings), `requestLogger()` bound to the request id |
| `src/server/adapters/clock.ts` | `Clock` (`systemClock`, `fakeClock`): the only source of "now" for business code |
| `src/lib/dates.ts` | `propertyDate()`: calendar date in the property's time zone (default `Asia/Kolkata`) |
| `src/lib/pagination.ts` | `parsePagination()`: page/pageSize from search params, clamped to `MAX_PAGE_SIZE` |
| `src/lib/next-path.ts` | `safeNextPath()`/`signInPath()`: same-site `next` for `/sign-in?next=`; the request-path header the proxy forwards |
| `src/lib/redact.ts` | `redact()`: sensitive fields (any case, compound names, arrays, errors) → `[redacted]`; used by the logger and audit |
| `src/lib/request-id.ts` | Request-id header name and validation (shared by proxy and logger) |
| `src/lib/utils.ts` | `cn()` class merging, re-exported from the shadcn `cn` package (replaces clsx + tailwind-merge) |
| `tests/support/` | Test-only stand-ins (`server-only`), the test database URL, global setup (reset + migrate), `totp.ts` (an independent RFC 6238 authenticator for tests/db and e2e) |
| `tests/db/` | Integration tests against the real test database (as `app_rw`; catalogue checks as admin); `isolation-and-audit.test.ts` lists every server action in `src/app` with its cross-organisation case (AC15) and every audited action with its one-row check (AC20) |
| `tests/ui/` | Checks of the design tokens (text contrast ≥ 4.5:1 in both themes, including the primary hover shade) |
| `tests/harness/` | Tests of the harness itself: repo hygiene (secrets ignored), the test-guard hook, rendering config + Edge scan, drift check, CI workflow shape |
| `scripts/verify.sh` | **The gate**: Prettier, ESLint, `next typegen` + `tsc`, dependency rules, `check_docs.py`, `plan.py validate`, migration drift, Vitest (exit 3 if the test database is down) |
| `.github/workflows/ci.yml` | CI on every push and pull request: Postgres 16 service, `scripts/verify.sh`, then `pnpm test:e2e`; actions pinned to SHAs |
| `scripts/seed-demo.ts`, `scripts/platform-grant.ts`, `scripts/ts-paths.mjs` | `pnpm db:seed-demo` and `pnpm platform:grant` (as app_rw, the app's env); `ts-paths.mjs` lets plain Node run `src/` TypeScript (`@/` alias, extensionless imports, `server-only`), so `src/` keeps to erasable syntax |
| `scripts/init.sh` | Install deps, activate `scripts/git-hooks/pre-commit` (verify on the staged snapshot) |
| `scripts/plan.py` | Spec/ticket frontmatter validation, AC coverage, `next` / `status` |
| `scripts/check_docs.py` | Fails on dead paths, version drift and broken structure in agent docs |
| `scripts/loop.sh` | Headless one-ticket-per-context loop (autonomy level 4 only) |
| `.claude/` | Hooks, commands (`feature`, `slice`, `retro`), judge agents (`spec-reviewer`, `evaluator`) |
| `.dependency-cruiser.cjs` | Layer rules below, with fix-it messages |
| `docs/` | Design docs 01–10, ADRs, specs, plans, harness, tech debt (map: `docs/README.md`) |

## Layers and allowed dependencies (enforced by `.dependency-cruiser.cjs`)

The rules are active now; the folders appear as features create them (doc 09 §9.3).

```
src/app (pages, layouts, server actions, route handlers)   src/components (feature UI)
        │ may import ▼                                              │ may import ▼
src/server/<module> services ─► src/server/db, src/server/adapters  src/components/ui (primitives)
        │                                                           │
        └──────────────► src/lib (pure: money, dates, schemas) ◄────┘
```

| Rule | Why |
|---|---|
| src/app and src/components use identity only through `src/server/identity/index.ts` | One entry for getCtx/authorize, so every entry point gets the same checks |
| src/app and src/components never import src/server/db | Every query goes through a service that applies `authorize()` and tenant scope (ADR-005) |
| src/server never imports src/app or src/components | Services stay UI-free and testable |
| src/lib imports nothing from app, components or server | Pure helpers usable on client and server |
| src/components/ui imports no server or feature code | Design-system primitives (ADR-013) |
| No circular imports; no test code or devDependencies in `src` | Layering stays visible; production bundle stays clean |

## Where do I change…

| To change | Edit |
|---|---|
| A security header or CSP source | `src/lib/security-headers.ts` (and its test) |
| A gate step | `scripts/verify.sh` (and METHODOLOGY §3 if the step is new) |
| A layer rule | `.dependency-cruiser.cjs` and the table above |
| Which docs are checked for dead paths | `scripts/check_docs.py` (`GUIDES`, `DESIGN_RECORDS`) |
| A mutation | Inside `withTenant`: the change, then `recordAudit(tx, …)`, both on `tx` (invariant 6) |
| A new tenant table | Give it `org_id`; in the same migration enable + force RLS and add the `tenant_isolation` policy (copy `drizzle/0002_tenant_isolation.sql`); `tests/db/roles.test.ts` fails otherwise |
| The database schema | `src/server/db/schema.ts`, then `pnpm db:generate --name <change>`; commit `drizzle/` (verify fails on drift) |
| A permission or a role's grant | `src/server/identity/permissions.ts` **and** doc 03 §3.5 together (`authorize.test.ts` parses the doc and compares every cell) |
| A sidebar section or who sees it | `src/components/shell/nav-items.ts` (`SECTIONS`: path + the permission it needs) |
| A new audited action | Record it with `recordAudit`, and add it to `AUDIT_ACTIONS` in `src/server/audit/actions.ts` (its label and the activity filter), and a case to `AUDIT_CASES` in `tests/db/isolation-and-audit.test.ts` |
| A new server action | Its cross-organisation case in `SERVER_ACTIONS`, `tests/db/isolation-and-audit.test.ts` (the test fails until it is listed) |
| What a page shows for a role without its permission | `forbidden()` from `next/navigation` (403, `src/app/o/[orgSlug]/forbidden.tsx` inside the shell; `experimental.authInterrupts`); `notFound()` stays for non-members and unseen records |
| What an entry point checks first | `getCtx(orgSlug)` (actions, routes) / `getPageCtx(orgSlug)` (pages), then `authorize(ctx, permission, resource)` |
| Who must use TOTP | `mfaRequiredCondition` in `src/server/identity/mfa.ts` (getCtx, disable refusal and the 8-character password minimum all follow it) |
| Read a user's memberships across organisations | `withUser(userId, …)` (read-only; `own_memberships` policy, ADR-005 amendment), as in `src/server/identity/memberships.ts` |
| The password policy | `src/server/identity/password.ts` (one rule set for sign-up, reset, change and invitations) |
| Which Better Auth endpoints exist | `DISABLED_PATHS` and the `before` hook in `src/server/identity/auth.ts` |
| What a demo account may not do, or what the demo contains | `DEMO_REFUSED_PATHS` in `src/server/identity/auth.ts`; `src/server/identity/demo.ts` (`seedDemo`, `findDemoAccount`) |
| A script that runs `src/` code | `scripts/<name>.ts` run as `node --import ./scripts/ts-paths.mjs` (see `db:seed-demo`); keep `src/` to erasable TypeScript (no enums, no parameter properties) |
| A sign-in or session limit | `src/server/env.ts` (values), `src/server/identity/auth.ts` (hooks, session options), `src/server/identity/privileged.ts` (who gets the 12 h cap, stored in `session.absolute_expires_at`), `src/server/identity/throttle.ts` (`auth_throttles`) |
| Invite or accept rules (token, expiry, acceptance limit) | `src/server/identity/invitations.ts`, `invitation-token.ts`; limits `INVITATION_VALID_DAYS`, `INVITE_ACCEPT_MAX_ATTEMPTS`/`INVITE_ACCEPT_WINDOW_MINUTES` in `src/server/env.ts` |
| Send an email | Add a template in `src/server/mail/templates.ts` (and its kind in `message.ts`), call `sendMail({...content, to, orgId, demo})` |
| Add an environment variable | `src/server/env.ts` schema, `.env.example`, README table, doc 09 §9.5 |
| Hook behaviour | `.claude/hooks/*.py` and `tests/harness/` |
