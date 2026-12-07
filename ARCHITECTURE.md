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
| `src/components/layout/` | Shared page building blocks of the management app: `PageHeader`, `StatTile`, `EmptyState`, `WelcomeBanner`, and `tableClasses` (the table style) |
| `src/components/brand/` | `BedGrid` (the decorative bed-grid motif, SVG; staggered fade in `bed-grid.css`) and `Wordmark` / `WordmarkMark` |
| `src/components/` | Shared UI: `bed-state-badge.tsx` (label + colour + icon), `theme/` (provider, switch), `landing/` (the public `/` page: `landing.css` palette and motion scoped to `.landing`, server sections in `hero.tsx`, `showcase.tsx`, `sections.tsx`, `site-footer.tsx`; client only for `site-header.tsx`, `showcase-tabs.tsx`, `accordion.tsx`, `reveal-on-scroll.tsx`; photos in `public/landing/`, credits in `docs/design/landing-credits.md`; palette contrast checked by `tests/ui/landing-palette.test.ts`) |
| `e2e/`, `playwright.config.ts` | Playwright against a production build as `app_rw`: axe light/dark at 320/1280 px, keyboard, theme, CSP, HTTP headers, `/dev/mailbox` (plus a second server started with `APP_ENV=production` for its 404), app shells per role (`shells.spec.ts`), member management and role switcher (`members.spec.ts`), the demo (`demo.spec.ts`: a second server with `DEMO_MODE=true` on port `E2E_PORT + 2` after the seed script); the accessibility pass of the identity pages (`accessibility.spec.ts`: axe light/dark at 320/1280 px, keyboard, inline errors, one request per double click) and the end-to-end journey sign-up → TOTP → invite → accept → revoke (`journey.spec.ts`); `e2e/support/accounts.ts` (verified owner sign-up including TOTP enrolment, `enterTotp()` for the sign-in's second step, `clientContext()`: one rate-limit bucket per browser context) |
| `src/proxy.ts` | Runs before every page, route and 404: `X-Request-ID`, per-request CSP nonce, security headers, the requested path for getCtx's sign-in redirect, the client address (`x-hm-client-ip` from the edge's `x-forwarded-for` entry, always overwritten), and a signed-out visit to `/o`, `/orgs`, `/portal`, `/account` → `/sign-in?next=` (cookie presence only; no I/O) |
| `src/server/reports/` | Dashboard and reports: `finance.ts` (the finance report: `financeReport`, `financeRows`, `financeLines`; one read-only snapshot over the ledger, payments and expenses), and part 1: `common.ts` (scope: active properties in the caller's scope, `todayIn` per property time zone), `metrics/{occupancy,vacancy,arrivals,overdue,tickets}.ts` (each metric's one query: count, page; the tile, the list and the export all read it), `command-centre.ts` (all metrics of one view in one REPEATABLE READ read-only transaction; `METRIC_PERMISSIONS` is the one visibility table), `lists.ts` (the drill-downs), `exports/` (`catalogue.ts` the six exportable reports, `request.ts`, `job.ts` the `report.export` handler, `download.ts`, `writers/` csv, xlsx (ExcelJS streaming), pdf) |
| `src/server/expenses/` | Expenses (F11.1): `record.ts`, `void.ts`, `receipts.ts` (two-step upload, download), `queries.ts` (filters, total, the rows the export reads), `export.ts` (registry entry), `demo.ts`; append-only by a database trigger |
| `src/app/o/[orgSlug]/reports/`, `src/app/o/[orgSlug]/expenses/` | The Reports section (index, six lists, the finance report, Your exports) and the Expenses section (list, record); the command centre is the "Today" block of the Overview page |
| `src/lib/client-ip.ts`, `src/lib/auth-paths.ts`, `src/lib/device.ts` | Client address from `x-forwarded-for` (`TRUSTED_PROXY_HOPS`); `requiresSignIn` and the session cookie names; user-agent label |
| `src/lib/security-headers.ts` | CSP and the other security headers; HSTS only when `APP_ENV=production` |
| `next.config.ts` | Cache Components and partial prefetching off (ADR-019); no `X-Powered-By` |
| `src/instrumentation.ts` | Server start-up hook; on Node.js calls `src/server/startup.ts` (env check, exit on failure) |
| `src/app/api/expense-receipts/[documentId]/`, `src/app/api/exports/[exportId]/` | `GET /api/expense-receipts/:id?org=` (staff session + `report.finance` → 302 to a 60 s receipt) and `GET /api/exports/:id?org=` (the requester only → 302, 202 pending, or one 404): dashboard-and-reports |
| `src/app/api/health/` | `GET /api/health`: liveness, no dependency checks |
| `src/app/api/ready/` | `GET /api/ready`: 200/503 from `src/server/health/readiness.ts` |
| `src/server/db/` | Drizzle schema (`schema.ts`: organisations, audit, captured mail, Better Auth's global tables (+ relations for its session ⋈ user join), memberships/scopes/invitations behind RLS, platform roles; no local imports, the drift check compiles a copy), pooled client (`client.ts`), `withTenant()` and `withUser()` (read-only, the user's own memberships across organisations; `tenant.ts`), `checkDatabase()` (`health.ts`) |
| `src/server/db/tls.ts`, `rds-ca.ts` | `sslmode=verify-full` → TLS verified against the pinned Amazon RDS roots (app, migrations, bootstrap); production refuses anything weaker (env schema) |
| `amplify.yml`, `scripts/smoke.sh` | Amplify build (secrets from Secrets Manager, migrate, build) and the deployed-environment smoke test (AC18) |
| `src/server/mail/` | `sendMail()` (never throws; logs `mail.send_failed` without address, code or token), `capture` backend (global `captured_mail` table) and `ses` backend (SESv2 `SendEmail` from `MAIL_FROM`), templates; demo-organisation mail is always captured |
| `src/app/dev/mailbox/` | `/dev/mailbox`: captured mail, newest first; 404 when `APP_ENV=production` |
| `src/server/identity/` | Identity (ADR-004/021): `auth.ts` (Better Auth on the shared pool: email + password, email codes for verification/reset only, TOTP two-factor plugin (10 encrypted backup codes, lockout, TOTP replay refused, trust-device ignored, `MFA_REQUIRED` on disable for required roles), database rate limits, password-policy hook, own sign-up endpoints off), `sign-up.ts` (`signUpOwner`: user + credential + organisation + owner membership + audit in one `withTenant` transaction), `password.ts` (`passwordSchema`/`checkPassword`, `common-passwords.json` blocklist), `slug.ts`, `mfa.ts` (`mfaRequiredCondition`: platform role or owner/admin in a non-demo organisation, used by getCtx; `mfaStatus`/`userHasMfa`; `recordMfaChange`: `mfa.enabled`/`mfa.disabled` audited once per active organisation of the user), `totp-setup.ts` (server-side QR SVG + manual key from the `otpauth://` URI, issuer "Jostel"), `pending-verification.ts` (page-scoped email cookies for verify/reset), `throttle.ts` (account-level limits in `auth_throttles`: failed sign-ins per account + IP, sign-ups per IP), `privileged.ts` (12 h session cap: owner/admin anywhere or a platform role, read through `withUser`; `capPrivilegedSessions` for a mid-session promotion), `sessions.ts` (current session, list/end the user's sessions (an ended session is audited `session.ended` in each of the user's organisations, the delete in the first one's transaction), request client IP), `http.ts` (`Retry-After` on every 429), `permissions.ts` (doc 03 §3.5 matrix as data, `assignableRoles`, platform permissions), `authorize.ts` (`authorize(ctx, permission, resource?)`: matrix + property scope + ownership → `NOT_FOUND`/`FORBIDDEN`), `ctx.ts` (`resolveCtx`/`loadCtx`: session → organisation by slug → membership → role → property scope; `mfa-required` for an unenrolled owner/admin; `resolvePortalCtx`: the resident membership's organisation), `get-ctx.ts` (`getCtx` for actions/routes, `getPageCtx`/`getPortalCtx`/`getPageMember`/`getPageUser` for pages; React `cache()` per request), `memberships.ts` (`userMemberships`, `landingPath`, `setActiveMembership`), `members.ts` (`changeMemberRole`/`revokeMember` under `staff.manage`: one `FOR UPDATE` over the org's active owner rows + caller + target serialises changes → `LAST_OWNER`; revoke deletes all the user's sessions; `switchActiveRole` stores the session's active membership; each audited), `invitations.ts` (`inviteStaff`/`resendInvitation`/`revokeInvitation`/`listStaff` under `staff.manage` (one pending invitation per org + email + role: partial unique index, a concurrent duplicate re-sends); `readInvitation`/`acceptInvitation` by token: claim by conditional update, new verified account or existing signed-in account, membership upsert, audit, privileged session cap), `invitation-token.ts` (`<orgId>.<32 random bytes>` tokens, SHA-256 hash stored; ADR-021 amendment), `demo.ts` (the demo organisation "Demo Hostels": `seedDemo` (idempotent, one `withTenant`, restores memberships, random unusable passwords, TOTP off, refuses real orgs/accounts), `isDemoAccount` (every membership in a demo org), `findDemoAccount` (the one-click sign-in opens only a seeded-state account)), `platform-grant.ts` (`grantPlatformRole`: verified, non-demo account; idempotent; caps sessions); in `auth.ts` the `/demo/sign-in` endpoint (DEMO_MODE, else 404) and `DEMO_REFUSED_PATHS` (FORBIDDEN for demo accounts); app code imports only `index.ts` (dependency rule) |
| `src/app/api/auth/[...all]/` | Better Auth's routes under `/api/auth/*` |
| `src/app/(auth)/` | Account pages: `/sign-up` (server action → `signUpOwner`, limited per IP), `/verify-email`, `/sign-in` (no referrer, noindex: `next` may carry an invitation link), `/forgot-password`, `/reset-password` (forms call Better Auth's rate-limited routes from the browser, never a server action: retro R17), `/account/security` (two-step sign-in on/off, sessions list, end a session, sign out), `/account/security/setup` (TOTP enrolment: password → QR + key → confirm → backup codes once; getCtx sends unenrolled owners/admins here), `/invite/[token]` (organisation and role; new person sets name + password, existing account accepts while signed in; no referrer, noindex) |
| `src/components/auth/` | Account forms: sign-up, verify email, sign-in, forgot/reset password, the one sign-out button + `use-sign-out.ts` (Better Auth `/api/auth/sign-out`, then `/sign-in?notice=signed-out`), `PasswordField` (hint, length meter, show/hide), `mfa-setup.tsx` (enrolment steps), `disable-mfa-form.tsx`, the sign-in form's TOTP / backup-code step, `auth-api.ts` (browser calls to `/api/auth/*`) |
| `src/app/o/[orgSlug]/` | The management shell (`layout.tsx`: `getPageCtx` + `getPageUser`, sidebar filtered by `roleAllows`) and its pages: Overview (next steps), `actions.ts` (`switchActiveRole`), `staff/` (members with change-role/revoke dialogs, pending invitations with re-send/revoke, invite form; 404 without `staff.manage` like the other sections), `activity/` placeholder (owner/admin, else 404; ticket 09 replaces it); 404 for non-members and residents, identical to an unknown slug. Every page calls `getPageCtx` itself (layouts don't re-render on navigation) |
| `src/app/orgs/`, `src/app/portal/` | Landing after sign-in: `/orgs` forwards a one-organisation user (or a resident-only user to `/portal`), otherwise the organisation picker; `/portal` the resident portal shell (`layout.tsx`: `getPortalCtx`, bottom navigation), Home placeholder and `profile/` (name, email, account security, theme, sign-out) |
| Feature modules: `src/server/<feature>/`, their pages under `src/app/o/[orgSlug]/` and `src/app/portal/`, their components in `src/components/<feature>/` | One row per feature module, page set and route in [`docs/design/codemap-features.md`](docs/design/codemap-features.md); add a new feature's rows there, not here |
| `src/lib/bed-state.ts`, `bed-codes.ts`, `money.ts` | `bedState` (the one derivation of the shown state), default bed codes, rupees ↔ paise |
| `src/components/staff/`, `src/components/invitations/` | Staff page forms (invite with role select, re-send/revoke buttons, `member-actions.tsx`: change-role and revoke confirmation dialogs) and the invitation acceptance form |
| `src/components/shell/demo-banner.tsx`, `src/components/auth/demo-sign-in.tsx` | "Demo data" banner (management shell and portal, demo organisation only); "Try the demo as …" buttons on `/sign-in` when `DEMO_MODE=true` |
| `src/components/shell/` | App shells: `nav-items.ts` (sections and the permission each needs, `managementNav`, `PORTAL_NAV`, `isCurrent`), `management-frame.tsx` (sticky sidebar from 768 px, slim top bar and menu disclosure below; one banner landmark), `portal-nav.tsx`, `platform-nav.tsx`, `user-menu.tsx` (Radix dropdown), `role-switcher.tsx` (role menu in the organisation block when the user has several roles here) |
| `src/lib/roles.ts` | Organisation and platform roles, membership statuses (the schema's check constraints are pinned to these by `schema.test.ts`) |
| `src/server/files/` | Private file storage (ADR-011): `FileStorage` (`types.ts`), `s3.ts` (presigned POST with key/type/size conditions, 60 s presigned GET as attachment, ranged GetObject for the magic-number read), `local.ts` (dev/test: `.storage/` + signed expiring tokens), `keys.ts` (`org/<orgId>/<uuid>`, never a file name), `magic.ts` (PDF/JPEG/PNG/WebP leading bytes), `index.ts` (`getStorage`, `getLocalStorage`: `null` in production) |
| `src/server/jobs/` | The job runner and outbox (ADR-010, ADR-023; feature 5): `queue.ts` (`enqueue(tx, job)`: a tenant row written in the caller's transaction, dedup by `(org, dedup_key)`), `registry.ts` (`registerJob(type, handler, { onDead })`; a handler returns `{ done, runAfter? }`), `handlers.ts` (**the one file that imports feature handlers**: `maintenance.emergency_mail`, `billing.cycle_run`, `billing.late_fee`, `import.parse`, `import.validate`, `import.commit`), `runner.ts` (`runJobs`: walks organisations, claims with `FOR UPDATE SKIP LOCKED` and a lease of `2 × JOB_BATCH_SECONDS`, runs each handler in its own `withTenant` with the outcome in the same transaction, backoff `min(2^attempts, 60)` minutes, `dead` after `JOB_MAX_ATTEMPTS`, a type without a handler here stays queued), `bearer.ts` (constant-time bearer check), `index.ts` (`enqueue`, `registerJob`, `runJobs`, `kickJobs(orgId, ids)`: runs a request's own jobs after commit for `JOB_KICK_SECONDS`, never throws); `POST /api/jobs/run` and `pnpm jobs:run [--loop]` (`scripts/run-jobs.ts`) call the runner |
| `src/server/settlement/` | Checkout and settlement (F10; checkout-and-settlement): `notices.ts` (`submitNotice`, `withdrawNotice`, reads), `exit.ts` (`confirmExit`: ends the stay, completes the notice, bed to Cleaning, then `finalizeEndedStay` in `src/server/billing/final.ts`), `prepare.ts` (`prepareSettlement`), `evidence.ts` (upload request/confirm and `authorizeEvidenceDownload`), `approval.ts` (`submitSettlement`, `disputeSettlement`, `returnSettlement`, `approveSettlement`: posts the `settlement` ledger transaction), `refund.ts` (`recordRefund`: the `refund` transaction), `view.ts` (live figures, lists, portal read), `demo.ts`, `export.ts`; lock order resident, then stay or settlement. The arithmetic is pure in `src/lib/settlement.ts`; pages `/o/[orgSlug]/checkout`, `/checkout/[stayId]`, `/portal/checkout`, route `/api/settlement-evidence/[documentId]`; `residentBalances` in `src/server/ledger/balances.ts` |
| `src/server/communications/` | Announcements, inbox, preferences and the email delivery log (part 1), plus part 2: `dispatch.ts` (job `communications.email_dispatch`: sends one batch of any source's queued deliveries, retries `MAIL_UNAVAILABLE` with backoff, defers in a read-only organisation, skips in a closed one), `deliveries.ts` (claim, prepare, render, record pieces both the page and the job use), `reminders.ts` (job `communications.dues_reminders`, the daily sweep: one notification and one delivery per invoice and stage, dedup keys, reads payment state only through `billing/balance.amountDue`), `reminder-log.ts` (the invoice panel, failures list and retry for finance staff), `scheduled.ts` (scheduled announcements and job `communications.publish_scheduled`, publishing through `publishInTx` in `announcements.ts`), `ses-events.ts` (SNS signature check and the bounce update behind `POST /api/mail/events`, ADR-027), `demo.ts`; stage rules live in `src/lib/reminders.ts` |
| `src/server/ledger/` | The ledger core (ADR-006): `postTransaction` (entries sum to zero, checked here and by a deferred trigger), `reverseTransaction` (once, `reverses_transaction_id` is unique), `invoicePosting` (the account mapping: receivable, revenue_rent, revenue_fees, deposit_liability); `ledger_transactions` and `ledger_entries` are append-only in Postgres |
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
| `docs/` | Design docs 01–10, the feature codemap, ADRs, specs, plans, harness, tech debt (map: `docs/README.md`) |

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
| A deduction category | `DEDUCTION_CATEGORIES` in `src/lib/settlement.ts` and `DEDUCTION_CATEGORY_VALUES` + its check in `src/server/db/schema.ts` (a migration), `prepareSettlementSchema` follows the list |
| A new payment method | `PAYMENT_METHOD_VALUES` and the checks in `src/server/db/schema.ts` (a migration), `src/lib/payments/labels.ts`, `recordPaymentInTx` in `src/server/payments/record.ts` |
| A new payment provider | An adapter in `src/server/adapters/payments/` (the `PaymentProvider` contract), `getPaymentProvider` there, a fixture set and an entry in `tests/db/payments-provider-contract.test.ts` |
| A mutation | Inside `withTenant`: the change, then `recordAudit(tx, …)`, both on `tx` (invariant 6) |
| A new tenant table | Give it `org_id`; in the same migration enable + force RLS and add the `tenant_isolation` policy (copy `drizzle/0002_tenant_isolation.sql`), **and** its export registry entry in `src/server/<module>/export.ts`; `tests/db/roles.test.ts` and `tests/db/export-registry.test.ts` fail otherwise |
| The database schema | `src/server/db/schema.ts`, then `pnpm db:generate --name <change>`; commit `drizzle/` (verify fails on drift) |
| A permission or a role's grant | `src/server/identity/permissions.ts` **and** doc 03 §3.5 together (`authorize.test.ts` parses the doc and compares every cell) |
| A sidebar section or who sees it | `src/components/shell/nav-items.ts` (`SECTIONS`: path + the permission it needs) |
| A new audited action | Record it with `recordAudit`, and add it to `AUDIT_ACTIONS` in `src/server/audit/actions.ts` (its label and the activity filter), and a case to `AUDIT_CASES` in `tests/db/isolation-and-audit.test.ts` |
| A new server action | Its cross-organisation case in `SERVER_ACTIONS`, `tests/db/isolation-and-audit.test.ts` (the test fails until it is listed) |
| A reminder stage or its catch-up | `DUES_REMINDER_OFFSETS` / `DUES_REMINDER_CATCH_UP_DAYS` in the env module; the rule is `currentStage` in `src/lib/reminders.ts`, the sweep `src/server/communications/reminders.ts` |
| A job that must run every day for every organisation | `registerJob(type, handler, { daily: { hourUtc } })` in `src/server/jobs/handlers.ts` (ADR-026); the handler decides what a read-only or closed organisation gets and owns catch-up |
| A new background job type | A handler `(tx, job, ctx) => { done }` in the feature, registered in `src/server/jobs/handlers.ts` (nowhere else), enqueued with `enqueue(tx, …)` in the business transaction; make it idempotent (delivery is at least once) |
| A new invoice line kind | `invoice_lines.kind` check in `src/server/db/schema.ts`, `invoicePosting` in `src/server/ledger/post.ts` (which account it posts to), `LINE_KIND_LABELS` in `src/lib/billing/labels.ts`; the PDF reads the snapshot, so it needs nothing |
| A new import kind or an import column | A field table in `src/lib/imports/fields.ts` (it drives the template, the mapping proposal and the example row), a `KindHandler` in `src/server/imports/<kind>-kind.ts` (`validateChunk`, `commitRow` through the domain function of the form) registered in `src/server/imports/registry.ts`, the permission in `KIND_PERMISSION` (`common.ts`) |
| A billing rule (rounding, periods, proration, the discount cap) | The pure functions in `src/lib/billing/` with their tests; the engine and the preview both call them |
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
| A metric's definition, who sees it, or a new exportable report | One file per metric in `src/server/reports/metrics/` (the tile, the list and the export all call it); `METRIC_PERMISSIONS` in `command-centre.ts` says who sees it; a new exportable report is one entry in `src/server/reports/exports/catalogue.ts` plus its value in `REPORT_EXPORT_REPORT_VALUES` (schema) |
| Send an email | Add a template in `src/server/mail/templates.ts` (and its kind in `message.ts`), call `sendMail({...content, to, orgId, demo})`; for mail that needs a delivery status, queue a row in `email_deliveries` in the business transaction and send it with `deliverMail` after commit (`src/server/communications/deliveries.ts`) |
| Send a notification (in-app) | `notify(tx, ctx, {userIds, kind, title, link, dedupKey})` from `src/server/communications` inside the business transaction (as `src/server/maintenance/notifications.ts` does); a fixed sentence, never personal data |
| An announcement's audience, an email preference or what is essential | `src/server/communications/audience-sql.ts` (who), `src/lib/notifications.ts` (`NOTIFICATION_CATALOGUE`), `src/server/communications/wants-email.ts` (the opt-out check at publish and at send) |
| Add an environment variable | `src/server/env.ts` schema, `.env.example`, README table, doc 09 §9.5 |
| Hook behaviour | `.claude/hooks/*.py` and `tests/harness/` |
