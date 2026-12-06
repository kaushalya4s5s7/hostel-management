---
type: spec
feature: foundation
status: approved
owner: human
approved_on: 2026-12-06
plan: docs/plans/foundation/
adrs: [ADR-001, ADR-002, ADR-003, ADR-005, ADR-012, ADR-013, ADR-014, ADR-015, ADR-018, ADR-019, ADR-020]
requirements: [N5, N7, N12, N13, N15, A2, A3, A5, A9]
---

# Spec: foundation

## Problem and why now
Every later feature needs the same base: a validated configuration, a database with committed
migrations and the two-layer tenant isolation plumbing, structured logs with request ids, one
error shape, an audit trail written in the same transaction, a controllable clock, a design
system, CI and a live deployment. Built once here, each feature after it only adds domain
behaviour. We know it's done when the app is deployed on Amplify, `/api/ready` reports the
production database healthy over TLS, and every invariant below has a test that fails when it
is broken.

## Scope
- In: env module; PostgreSQL 16 locally (Docker) and on RDS; Drizzle + committed migrations;
  database roles (`migrator`, `app_rw`) and `withTenant` (RLS); the `organizations` table (the
  tenancy root that audit and RLS need) and `audit_log`; logger + request id; `Result` and
  route error envelope; `Clock`; pagination parsing; security headers; health/ready; design
  tokens, base UI primitives, root layout and a public landing page; CI (GitHub Actions);
  walking skeleton on Amplify (`ap-south-1`) with RDS.
- Out (explicitly): authentication, memberships, `authorize()`, app shells and navigation
  (feature 1 `identity-and-access`: the shells need roles to show the right navigation);
  S3, SES and the job runner (the features that first need them); the full CDK stack (grows per
  feature, completed in `release`).

## Behaviour (what, not how)
- **Configuration:** the app validates all environment variables at start-up. A missing or
  invalid required variable stops the process with a message naming the variable, never its
  value. `.env.example` lists every variable the code reads, without values.
- **Health:** `GET /api/health` → 200 `{"status":"ok"}` with no dependency checks.
  `GET /api/ready` → 200 `{"status":"ready","checks":{"database":"ok"}}`, or 503
  `{"status":"not_ready","checks":{"database":"failed"}}` (doc 03 §3.4). Storage joins the
  checks in feature 3.
- **Request id (A3):** every response carries `X-Request-ID`. An incoming value matching
  `^[A-Za-z0-9-]{1,64}$` is kept; anything else is replaced with a generated id. Every log
  line written while serving the request carries the same id.
- **Logs:** one JSON object per line (level, time, message, request id, reason code where
  relevant). Sensitive fields are redacted.
- **Errors:** server actions return `Result<T>` (doc 03 §3.2); route handlers return
  `{"error":{"code","message"}}`. An unexpected exception becomes `INTERNAL` with a generic
  message; the detail goes only to the log, with the request id.
- **Database:** migrations in `drizzle/` build the schema from empty. The app connects as
  `app_rw`, which owns no tables and cannot bypass RLS. Tenant tables (here: `audit_log`)
  have RLS enabled and forced; `withTenant` sets the organisation for one transaction only.
- **Audit (N7):** a mutation records actor, organisation, action, entity, reason, request id
  and redacted before/after values in the same transaction. Audit rows cannot be updated or
  deleted by the application role.
- **Time:** business code reads time from a `Clock`; tests use a fake clock. Calendar dates
  are computed in the property's timezone (default `Asia/Kolkata`).
- **Rendering (ADR-019):** Cache Components and partial prefetching are off; no route uses the
  Edge runtime.
- **Security headers:** HSTS (production), a nonce-based Content-Security-Policy,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `frame-ancestors 'none'`, a restrictive `Permissions-Policy`.
- **UI:** one token set (colour, spacing, radius, type) in light and dark; base primitives
  (button, input, label, card, badge with text, skeleton, toast); root layout with `lang`,
  skip link and theme switch that remembers the choice; a public landing page that says what
  the product is (it replaces the starter page; sign-in arrives in feature 1).
- **CI:** every push and pull request runs `scripts/verify.sh` and the Playwright suite
  against Postgres 16; any failure fails the run.
- **Deployment:** `main` deploys to Amplify Hosting in `ap-south-1`; migrations run in the
  deploy with the `migrator` role before the new build serves traffic.

## Acceptance criteria
- AC1: Given a required variable (`DATABASE_URL`) is missing or malformed, when the env module
  loads, then it throws an error naming that variable and not printing any value; given all
  variables are valid, it returns typed values with documented defaults (doc 09 §9.5).
- AC2: Given `.env.example`, when compared with the variables the env schema declares, then
  both lists are identical and no line in `.env.example` has a value.
- AC3: `GET /api/health` returns 200 `{"status":"ok"}` even when the database is unreachable.
- AC4: `GET /api/ready` returns 200 with `checks.database = "ok"` when the database answers,
  and 503 with `checks.database = "failed"` when it doesn't, within 3 s, without exposing the
  error text or connection details.
- AC5: Every response (page, route handler, 404) has `X-Request-ID`; a valid incoming id is
  echoed unchanged; an invalid one (`bad id!`, 65 characters) or a missing one is replaced by a
  generated id.
- AC6: A log line written while handling a request contains that request's id; logging an
  object with `password`, `token`, `secret`, `authorization`, `cookie`, `email` or `phone`
  fields (at any depth up to 3) outputs them as `[redacted]`.
- AC7: A server action that throws an unexpected error returns
  `{ ok: false, error: { code: "INTERNAL", message: <generic> } }` and logs the error with the
  request id; a Zod failure returns `VALIDATION_FAILED` with `fieldErrors`; a route handler
  that throws returns 500 `{"error":{"code":"INTERNAL","message":<generic>}}`.
- AC8: Applying all committed migrations to an empty database succeeds, and `scripts/verify.sh`
  fails when the Drizzle schema differs from the committed migrations.
- AC9: Connected as `app_rw`: the role owns no table and has `NOBYPASSRLS`; a catalogue check
  fails if any table with an `org_id` column lacks RLS enabled **and** forced.
- AC10: Inside `withTenant(orgA)` only org A's `audit_log` rows are visible; inserting a row
  for org B is rejected; outside any tenant transaction a query returns zero rows; after a
  `withTenant` transaction commits or rolls back, the same pooled connection has no tenant
  set.
- AC11: An audit entry written inside a transaction that rolls back leaves no row; a committed
  one has actor, org, action, entity type and id, reason, request id and redacted before/after;
  `UPDATE` and `DELETE` on `audit_log` as `app_rw` fail.
- AC12: With the fake clock set to 2026-03-31T18:29:59Z the property date (Asia/Kolkata) is
  2026-03-31, and at 18:30:00Z it is 2026-04-01; system and fake clocks share one interface.
- AC13: Pagination parsing returns page size 20 by default, clamps requests above 100 to 100,
  and rejects zero, negative or non-integer values with `VALIDATION_FAILED`.
- AC14: `next.config` has Cache Components and partial prefetching disabled, and a check fails
  if any file under `src/` declares the Edge runtime.
- AC15: Responses carry the security headers listed under Behaviour; the CSP nonce differs
  between two requests; HSTS is present only when `APP_ENV=production`.
- AC16: The landing page and the root layout pass an axe scan with no serious or critical
  violations, in light and dark themes, at 320 px and 1280 px; it is fully usable by keyboard
  (skip link first, visible focus); the theme choice survives a reload.
- AC17: CI (GitHub Actions) runs `scripts/verify.sh` and Playwright with a Postgres 16 service
  on every push and pull request, and a failing step fails the run.
- AC18: Against the live Amplify URL: `/api/health` → 200, `/api/ready` → 200 with the RDS
  connection using `sslmode=verify-full`, `X-Request-ID` and the security headers present, and
  the landing page renders.

## Edge cases and failure modes
- Database down at start-up: the app still starts; health stays 200, ready is 503 (AC3, AC4).
- Slow database: the readiness check times out at 3 s instead of hanging (AC4).
- Two requests sharing one pooled connection in sequence for different organisations: the
  second never sees the first's tenant (AC10).
- A forged `X-Request-ID` with control characters or log-injection text is replaced (AC5).
- A secret or personal field nested inside a logged error object is redacted (AC6).
- A migration that would drop data: not allowed in this feature; migrations are additive
  (expand/contract, doc 10 §10.8.2).
- A deploy whose migration fails leaves the previous build serving (Amplify keeps the last
  successful deploy).

## Non-functional
- Latency: `/api/health` p95 < 50 ms; `/api/ready` < 3 s worst case (doc 10 §10.1).
- Limits from env only: `DB_POOL_MAX` (3), `PAGE_SIZE` (20), `MAX_PAGE_SIZE` (100), `LOG_LEVEL`.
- Accessibility: WCAG 2.2 AA target; keyboard path; 320 px (N13).
- Observability: JSON logs to CloudWatch with request id (N12).
- Security: no secrets in the repo, logs or client bundle; production DB credentials come from
  AWS Secrets Manager (ADR-002, doc 10 §10.8.1).

## Decisions
No new ADR. Scope note: the app shells move from feature 0 to feature 1 (doc 09 §9.1 updated
in the same change), because their navigation depends on roles.
