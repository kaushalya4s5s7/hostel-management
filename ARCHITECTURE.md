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
| `src/app/` | App Router entry: root `layout.tsx` (fonts, `lang="en-IN"`, skip link, theme provider with the CSP nonce, toaster), public landing `page.tsx`, CSP-clean `not-found.tsx`, `globals.css` (design tokens, light/dark, bed-state colours) |
| `src/components/ui/` | shadcn/ui primitives (button, input, label, card, badge, skeleton) sized for 44 px touch targets; `toast.tsx` (Radix Toast, `toast()`) |
| `src/components/` | Shared UI: `bed-state-badge.tsx` (label + colour + icon), `theme/` (provider, switch), `landing/` |
| `e2e/`, `playwright.config.ts` | Playwright against a production build as `app_rw`: axe light/dark at 320/1280 px, keyboard, theme, CSP, HTTP headers, `/dev/mailbox` (plus a second server started with `APP_ENV=production` for its 404) |
| `src/proxy.ts` | Runs before every page, route and 404: `X-Request-ID`, per-request CSP nonce, security headers (no I/O) |
| `src/lib/security-headers.ts` | CSP and the other security headers; HSTS only when `APP_ENV=production` |
| `next.config.ts` | Cache Components and partial prefetching off (ADR-019); no `X-Powered-By` |
| `src/instrumentation.ts` | Server start-up hook; on Node.js calls `src/server/startup.ts` (env check, exit on failure) |
| `src/app/api/health/` | `GET /api/health`: liveness, no dependency checks |
| `src/app/api/ready/` | `GET /api/ready`: 200/503 from `src/server/health/readiness.ts` |
| `src/server/db/` | Drizzle schema (`schema.ts`: organisations, audit, captured mail, Better Auth's global tables, memberships/scopes/invitations behind RLS, platform roles; no local imports, the drift check compiles a copy), pooled client (`client.ts`), `withTenant()` (`tenant.ts`), `checkDatabase()` (`health.ts`) |
| `src/server/db/tls.ts`, `rds-ca.ts` | `sslmode=verify-full` → TLS verified against the pinned Amazon RDS roots (app, migrations, bootstrap); production refuses anything weaker (env schema) |
| `amplify.yml`, `scripts/smoke.sh` | Amplify build (secrets from Secrets Manager, migrate, build) and the deployed-environment smoke test (AC18) |
| `src/server/mail/` | `sendMail()` (never throws; logs `mail.send_failed` without address, code or token), `capture` backend (global `captured_mail` table) and `ses` backend (SESv2 `SendEmail` from `MAIL_FROM`), templates; demo-organisation mail is always captured |
| `src/app/dev/mailbox/` | `/dev/mailbox`: captured mail, newest first; 404 when `APP_ENV=production` |
| `src/server/identity/` | Identity (ADR-004/021): `auth.ts` (Better Auth on the shared pool: email + password, email codes for verification/reset only, database rate limits, password-policy hook, own sign-up endpoints off), `sign-up.ts` (`signUpOwner`: user + credential + organisation + owner membership + audit in one `withTenant` transaction), `password.ts` (`passwordSchema`/`checkPassword`, `common-passwords.json` blocklist), `slug.ts`, `mfa.ts`, `pending-verification.ts`; app code imports only `index.ts` |
| `src/app/api/auth/[...all]/` | Better Auth's routes under `/api/auth/*` |
| `src/app/(auth)/` | Public account pages: `/sign-up` (server action → `signUpOwner`), `/verify-email` (calls Better Auth's rate-limited code endpoints) |
| `src/components/auth/` | Account forms: sign-up, verify email, `PasswordField` (hint, length meter, show/hide) |
| `src/lib/roles.ts` | Organisation and platform roles, membership statuses (the schema's check constraints are pinned to these by `schema.test.ts`) |
| `src/server/audit/record.ts` | `recordAudit(tx, entry)`: one redacted audit row in the caller's tenant transaction |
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
| `src/lib/redact.ts` | `redact()`: sensitive fields (any case, compound names, arrays, errors) → `[redacted]`; used by the logger and audit |
| `src/lib/request-id.ts` | Request-id header name and validation (shared by proxy and logger) |
| `src/lib/utils.ts` | `cn()` class merging, re-exported from the shadcn `cn` package (replaces clsx + tailwind-merge) |
| `tests/support/` | Test-only stand-ins (`server-only`), the test database URL, global setup (reset + migrate) |
| `tests/db/` | Integration tests against the real test database (as `app_rw`; catalogue checks as admin) |
| `tests/harness/` | Tests of the harness itself: repo hygiene (secrets ignored), the test-guard hook, rendering config + Edge scan, drift check, CI workflow shape |
| `scripts/verify.sh` | **The gate**: Prettier, ESLint, `next typegen` + `tsc`, dependency rules, `check_docs.py`, `plan.py validate`, migration drift, Vitest (exit 3 if the test database is down) |
| `.github/workflows/ci.yml` | CI on every push and pull request: Postgres 16 service, `scripts/verify.sh`, then `pnpm test:e2e`; actions pinned to SHAs |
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
| The password policy | `src/server/identity/password.ts` (one rule set for sign-up, reset, change and invitations) |
| Which Better Auth endpoints exist | `DISABLED_PATHS` and the `before` hook in `src/server/identity/auth.ts` |
| Send an email | Add a template in `src/server/mail/templates.ts` (and its kind in `message.ts`), call `sendMail({...content, to, orgId, demo})` |
| Add an environment variable | `src/server/env.ts` schema, `.env.example`, README table, doc 09 §9.5 |
| Hook behaviour | `.claude/hooks/*.py` and `tests/harness/` |
