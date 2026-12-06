# 9. Implementation Plan: Phase 1 in buildable chunks

> **Proposed** (2026-12-06), pending human approval in Phase 1. Each feature row becomes **one
> spec** (`docs/specs/<feature>.md`) and **one plan** (`docs/plans/<feature>/`) of
> vertical-slice tickets. Requirement ids → `docs/design/01-requirements.md`; ADRs →
> `docs/decisions/08-decisions.md`.

## 9.1 Features, in build order

The order follows PRD §14's dependency chain (identity/scope → property/bed → resident/import
→ billing/payments → ledger/settlement → portal/dashboard). **After every feature the app is
deployable and coherent**, so whatever is finished by the deadline is a working product, not
half-built screens.

| # | Feature | Delivers | Requirements | ADRs | Priority |
|---|---|---|---|---|---|
| 0 | `foundation` | Scaffold hardening; harness (hooks, verify, judges) for TypeScript; Postgres (Docker) + Drizzle + migrations; env module; logger + request id; error/`Result` envelope; `Clock`; audit log module; health/ready; design tokens + app shells (management, portal); CI; **walking skeleton deployed to Amplify** | N5, N7, N12, N13, N15, A2, A3 | 001, 002, 003, 012, 013, 014, 015, 018, 019, 020 | Must |
| 1 | `identity-and-access` | Owner sign-up creates an organisation; sign-in/out; email verification + OTP reset; TOTP MFA for privileged roles; memberships, roles, property scopes; `authorize()` + permission matrix; staff invites, revoke (sessions end); activity view; demo sign-in | F1.4, F14, N3, N4, A1, A7 | 004, 005, 017 | Must |
| 2 | `properties-and-inventory` | Properties, blocks, floors, settings/policies, archive; room types, rooms, beds, rates, bed states; occupancy board (labels + colour); physical vs sellable counts | F1.1–F1.3, F1 AC, F2 | 002, 005 | Must |
| 3 | `residents` | Resident profiles, contacts, emergency contact; document upload/download (S3 presigned) + verification status; resumable resident invite; duplicate review within org; resident timeline | F4 | 011, 005 | Must |
| 4 | `allocation-and-check-in` | Hold with expiry, assign, transfer (effective date, reason, rate), cancel; check-in (rules ack, keys, billing start); concurrency-safe via exclusion constraint | F3, F6 | 007, 008 | Must |
| 5 | `billing` | Billing cycles; charge lines (rent, fees, extras, discounts, concessions, prorations, late fees); cycle run as chunked idempotent job; invoice issue + PDF; adjustments | F7 | 006, 008, 010, 016 | Must |
| 6 | `payments-and-ledger` | Offline payments (idempotent form); online via provider adapter (simulated + Razorpay test) with signed webhooks; partial/advance; allocation to invoices; receipts PDF; proof review; append-only ledger; reconciliation view (unmatched) | F8, F9 | 006, 008, 009, 016 | Must |
| 7 | `checkout-and-settlement` | Notice (timestamped, policy period), inspection + itemised deductions, maker-checker approval, refund record (≤ refundable, once), physical exit releases bed to cleaning | F10 | 006, 007, 008 | Must |
| 8 | `maintenance` | Complaints (category, photo, priority, emergency routing), assignment to maintenance staff, status timeline, close/reopen; maintenance staff task view | F12, F14.1 (tasks) | 005, 011 | Must |
| 9 | `resident-portal` | Mobile-first portal: home, my room, dues + pay online, receipts/invoices, complaints, notices, documents, support contacts; post-checkout restricted access | F15 | 005, 013 | Must |
| 10 | `dashboard-and-reports` | Command centre (occupancy, sellable vacancy, arrivals, departures, overdue dues, open tickets) with drill-down; expenses (receipt upload); finance reports (cash/accrual, deposits ≠ revenue); CSV/Excel/PDF exports with filters | F11, F16 | 006, 016 | Must |
| 11 | `communications` | Announcements by property/role; scheduled dues reminders (outbox, dedup); in-app + email (SES) channels; preferences/consent; delivery log with failures | F13 | 010 | Should |
| 12 | `bulk-import` | Templates (CSV/XLSX); upload → map → dry run → review → commit; row errors; duplicate resolution; idempotent batches; opening balances with provenance | F5 | 008, 016 | Must |
| 13 | `subscriptions-and-support` | Plans + entitlements (beds/properties quotas, atomic), trial/grace/read-only, platform admin console, support cases, time-limited audited support access, organisation export, account closure | F17 | 005, 008 | Should |
| 14 | `release` | AWS resources (RDS, S3, SES, Scheduler, WAF, secrets), demo seed + reset, README (features, live link, config table, demo accounts, how to test), full E2E against the live URL, final reviews | N9, N10, N14, A1 | 015, 017 | Must |

**Order rationale.**
- Foundation and identity first, because every later feature needs scope, audit and the
  error envelope.
- Inventory before residents, residents before allocation (FR-03 needs both), allocation before
  billing (rates and stay dates drive invoices), billing before payments and ledger, and the
  ledger before settlement and reports.
- The portal comes after the features it shows.
- Import comes late because it writes into every earlier module (residents, beds, opening
  balances), so it reuses their services instead of duplicating rules.
- Communications and subscriptions are Phase 1 but have the fewest dependants, so they come
  last; they are marked *Should* only for scheduling.
- Release closes the loop. The walking skeleton is deployed in feature 0, so deployment is never
  a last-minute risk.

## 9.2 Chunking rule (how each feature is sliced into tickets)

- Each ticket is a **vertical slice**: schema/migration → service (rules + transaction + audit)
  → server action/route → UI screen → tests (unit + integration + one E2E path), small enough for
  one context.
- The first ticket of every feature is the **tracer bullet**: the thinnest end-to-end path (e.g.
  "create one bed and see it on the board").
- Edge cases from the spec (another tenant, wrong role, retry/duplicate, concurrency, empty/huge)
  are tickets, not afterthoughts.
- Every write path ends with an audit entry and passes the cross-tenant test generator.

## 9.3 Source layout (created in feature 0)

```
src/
  app/
    (marketing)/            sign-in, sign-up, demo entry
    (app)/[orgSlug]/        management app shell: overview, properties, residents, finance,
                            maintenance, staff, reports, settings (PRD §11)
    (portal)/portal/        resident portal (mobile-first)
    api/                    route handlers: health, ready, jobs/run, webhooks/payments,
                            files, exports, auth
  components/ui/            shadcn/ui primitives (design system)
  components/<feature>/     feature UI components
  server/
    db/                     drizzle schema, client, scoped data access
    auth/                   Better Auth config, session → Ctx
    authz/                  permission matrix, authorize()
    <module>/               services: properties, inventory, residents, allocation,
                            billing, payments, ledger, settlement, maintenance,
                            communications, reports, imports, subscriptions, audit, jobs
    adapters/               storage (s3|local), mail (ses|console), payments
                            (simulated|razorpay), clock
    env.ts  logger.ts  errors.ts
  lib/                      shared pure helpers (money, dates, zod schemas)
drizzle/                    committed migrations
tests/                      integration + concurrency tests, fixtures
e2e/                        Playwright journeys
scripts/                    harness (verify, init, plan, check_docs, smoke) + seed
```

## 9.4 Test matrix (summary; each spec lists its own cases)

| Area | Cases |
|---|---|
| Tenancy & authz | Every permission × every role × own/other org/property → allowed / 404; revoked session denied; resident sees only own records |
| Inventory | Unique bed ids per property; blocked/maintenance bed not allocatable; physical vs sellable counts reconcile with bed list |
| Allocation | N parallel assigns → 1 winner; transfer keeps old billing; hold expiry at the exact boundary (fake clock); cancel releases the hold |
| Billing | Re-run cycle → no duplicates; mid-month join/transfer proration; discount + late fee totals; rounding; issued invoice immutable |
| Payments & ledger | Duplicate webhook → 1 payment; bad signature rejected; partial/advance balances; Σ ledger = invoices − payments ± adjustments; ledger rows never updated or deleted |
| Settlement | 10000 − 2000 = 8000; refund > refundable rejected; double refund rejected; self-approval rejected |
| Files | Other tenant/resident → 404; wrong type/oversize rejected; download is attachment |
| Import | Dry run writes nothing; same batch twice → no duplicates; invalid rows isolated; totals match |
| Notifications | One reminder per event; failure visible; rollback sends nothing |
| Dashboard/reports | Dashboard count = list count = export rows; deposits not in revenue |
| UX/E2E | Each journey per role on desktop and 320 px; keyboard path; axe scan with no serious violations |
| Ops | Health/ready; env validation fails fast; request id echoed |

## 9.5 Configuration (env → `src/server/env.ts`)

| Env var | Default | Meaning | Feature |
|---|---|---|---|
| `DATABASE_URL` | — (required) | Postgres connection (TLS in production) | 0 |
| `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` | — (required) | Auth signing secret / public base URL | 1 |
| `APP_ENV` | `development` | `development` / `test` / `production` | 0 |
| `LOG_LEVEL` | `info` | Log level | 0 |
| `STORAGE_BACKEND` / `S3_BUCKET` / `AWS_REGION` | `local` / — / `ap-south-1` | File storage | 3 |
| `MAX_UPLOAD_BYTES` | `5242880` | Upload cap (below the 6 MB platform limit) | 3 |
| `MAIL_BACKEND` / `MAIL_FROM` | `console` / — | `ses` in production | 1, 11 |
| `PAYMENT_PROVIDER` | `simulated` | `simulated` / `razorpay` | 6 |
| `PAYMENT_WEBHOOK_SECRET` | — (required) | HMAC secret for webhooks | 6 |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | — | Test-mode keys (optional) | 6 |
| `APPROVAL_THRESHOLD_PAISE` | `500000` | Maker-checker threshold (₹5,000) | 6, 7 |
| `JOB_RUNNER_SECRET` | — (required) | Auth for `/api/jobs/run` | 5 |
| `JOB_BATCH_SECONDS` | `40` | Max work per runner call (< 60 s platform limit) | 5 |
| `PAGE_SIZE` / `MAX_PAGE_SIZE` | `20` / `100` | List pagination | 0 |
| `DEMO_MODE` | `false` | Show demo sign-in and seed the demo org | 1, 14 |

Doc 02 derives the defaults whose value matters (batch seconds, upload cap, page sizes).

## 9.6 Explicitly NOT building
- PRD FR-18…FR-41 (Phase 2, 3 and future).
- WhatsApp/SMS delivery (channel interface only), live payment settlement, KYC/e-sign/DigiLocker.
- Postgres row-level security, private RDS + NAT, SQS workers, RDS Proxy, a CDK stack beyond
  what release needs. Each is in `docs/tech-debt.md` with its trigger.
- Regional language translations (strings stay translatable; formatting is locale-aware).

## 9.7 Schedule against the deadline (2026-12-07 16:00 IST)

| Window (IST) | Work |
|---|---|
| Dec 6, 15:00–16:00 | Phase 1: approve ADRs + this plan; glossary; lean docs 02–07, 10 |
| 16:00–18:00 | Feature 0 `foundation` (incl. Amplify walking skeleton) |
| 18:00–Dec 7, 08:00 | Features 1–9 (core lifecycle), one spec + tickets + review each |
| Dec 7, 08:00–12:00 | Features 10–13 |
| 12:00–14:30 | Feature 14 `release`: AWS resources, seed, live E2E, reviews, fixes |
| 14:30–16:00 | Buffer: final verify, README, submission |

If the schedule slips, features 11 and 13 are reduced first (each keeps a working minimal
slice). The core lifecycle (0–10, 12, 14) is protected.
