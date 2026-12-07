# 9. Implementation Plan: Phase 1 in buildable chunks

> **Approved** (2026-12-06) and built: Phase 1 is complete (2026-12-08). Each feature row is **one
> spec** (`docs/specs/<feature>.md`) and **one plan** (`docs/plans/<feature>/`) of
> vertical-slice tickets. Requirement ids → `docs/design/01-requirements.md`; ADRs →
> `docs/decisions/08-decisions.md`.

## 9.1 Features, in build order

The order follows PRD §14's dependency chain (identity/scope → property/bed → resident/import
→ billing/payments → ledger/settlement → portal/dashboard). **After every feature the app is
deployable and coherent** (verify GREEN, deployed, demoable), never half-built screens.

| # | Feature | Delivers | Requirements | ADRs |
|---|---|---|---|---|
| 0 | `foundation` | Scaffold hardening (the harness itself was installed in Phase 0); Postgres (Docker) + Drizzle + migrations; env module; logger + request id; error/`Result` envelope; `Clock`; audit log module; health/ready; security headers; design tokens + base UI primitives + landing page; CI; **walking skeleton deployed to Amplify** | N5, N7, N12, N13, N15, A2, A3 | 001, 002, 003, 012, 013, 014, 015, 018, 019, 020 |
| 1 | `identity-and-access` | App shells (management sidebar, mobile portal) with role-based navigation; owner sign-up creates an organisation; sign-in/out; email verification + OTP reset; TOTP MFA for privileged roles; memberships, roles, property scopes; `authorize()` + permission matrix; staff invites, revoke (sessions end); activity view; demo sign-in | F1.4, F14, N3, N4, A1, A7 | 004, 005, 017 |
| 2 | `properties-and-inventory` | Properties, blocks, floors, settings/policies, archive; room types, rooms, beds, rates, bed states; occupancy board (labels + colour); physical vs sellable counts | F1.1–F1.3, F1 AC, F2 | 002, 005 |
| 3 | `residents` | Resident profiles, contacts, emergency contact; document upload/download (S3 presigned) + verification status; resumable resident invite; duplicate review within org; resident timeline | F4 | 011, 005 |
| 4 | `allocation-and-check-in` | Hold with expiry, assign, transfer (effective date, reason, rate), cancel; check-in (rules ack, keys, billing start); concurrency-safe via exclusion constraint | F3, F6 | 007, 008 |
| 5 | `billing` | Billing cycles; charge lines (rent, fees, extras, discounts, concessions, prorations, late fees); cycle run as chunked idempotent job; invoice issue + PDF; adjustments | F7 | 006, 008, 010, 016 |
| 6 | `payments-and-ledger` | Offline payments (idempotent form); online via provider adapter (simulated + Razorpay test) with signed webhooks; partial/advance; allocation to invoices; receipts PDF; proof review; append-only ledger; reconciliation view (unmatched) | F8, F9 | 006, 008, 009, 016 |
| 7 | `checkout-and-settlement` | Notice (timestamped, policy period), inspection + itemised deductions, maker-checker approval, refund record (≤ refundable, once), physical exit releases bed to cleaning | F10 | 006, 007, 008 |
| 8 | `maintenance` | Complaints (category, photo, priority, emergency routing), assignment to maintenance staff, status timeline, close/reopen; maintenance staff task view | F12, F14.1 (tasks) | 005, 011 |
| 9 | `resident-portal` | Mobile-first portal: home, my room, dues + pay online, receipts/invoices, complaints, notices, documents, support contacts; post-checkout restricted access | F15 | 005, 013 |
| 10 | `dashboard-and-reports` | Command centre (occupancy, sellable vacancy, arrivals, departures, overdue dues, open tickets) with drill-down; expenses (receipt upload); finance reports (cash/accrual, deposits ≠ revenue); CSV/Excel/PDF exports with filters | F11, F16 | 006, 016 |
| 11 | `communications` | Announcements by property/role; scheduled dues reminders (outbox, dedup); in-app + email (SES) channels; preferences/consent; delivery log with failures | F13 | 010 |
| 12 | `bulk-import` | Templates (CSV/XLSX); upload → map → dry run → review → commit; row errors; duplicate resolution; idempotent batches; opening balances with provenance | F5 | 008, 016 |
| 13 | `subscriptions-and-support` | Plans + entitlements (beds/properties quotas, atomic), trial/grace/read-only, platform admin console, support cases, time-limited audited support access, organisation export, account closure | F17 | 005, 008 |
| 14 | `release` | AWS resources (RDS, S3, SES, Scheduler, WAF, secrets), demo seed + reset, README (features, live link, config table, demo accounts, how to test), full E2E against the live URL, final reviews | N9, N10, N14, A1 | 015, 017 |

**Order rationale.**
- Foundation and identity first, because every later feature needs scope, audit and the
  error envelope.
- Inventory before residents, residents before allocation (FR-03 needs both), allocation before
  billing (rates and stay dates drive invoices), billing before payments and ledger, and the
  ledger before settlement and reports.
- The portal comes after the features it shows.
- Import comes late because it writes into every earlier module (residents, beds, opening
  balances), so it reuses their services instead of duplicating rules.
- Communications and subscriptions have the fewest dependants, so they come last.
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
| `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` | — (required, 32+ characters) / — (required in production) | Auth signing secret / public base URL | 1 |
| `APP_ENV` | `development` | `development` / `test` / `production` | 0 |
| `LOG_LEVEL` | `info` | Log level | 0 |
| `STORAGE_BACKEND` / `S3_BUCKET` / `AWS_REGION` | `local` / — / `ap-south-1` | File storage | 3 |
| `TRIAL_DAYS` / `GRACE_DAYS` / `SUPPORT_ACCESS_MAX_HOURS` | `14` / `7` / `72` | Trial length, days of grace after a trial or period ends (then read-only), longest support access grant | 17 |
| `CLOSURE_RETENTION_DAYS` | `30` (7 to 365) | Account closure (subscriptions part 2): days between closing and purge; the owner can reopen until then | 17 |
| `ORG_EXPORT_MAX_ROWS` / `ORG_EXPORT_BUDGET_SECONDS` / `ORG_EXPORT_MAX_PER_DAY` / `ORG_EXPORT_KEEP_DAYS` | `500000` / `40` (5 to 50) / `5` / `7` | Organisation export (subscriptions part 2): most rows, seconds it may run in the request, requests per organisation per 24 h, days an archive stays downloadable | 17 |
| `MAX_UPLOAD_BYTES` | `5242880` | Upload cap (below the 6 MB platform limit) | 3 |
| `TICKET_MAX_PHOTOS` / `TICKET_REOPEN_DAYS` | `3` / `7` | Photos per maintenance ticket; days after resolve or close during which a ticket can be reopened | 8 |
| `MAIL_BACKEND` / `MAIL_FROM` | `capture` / — | `capture` keeps mail for `/dev/mailbox`; `ses` required in production, and then `MAIL_FROM` too | 1, 11 |
| `OTP_VALID_MINUTES` / `INVITATION_VALID_DAYS` | `10` / `7` | Verification/reset code and staff invitation validity (doc 02 §2.8); the mail text and the expiry check read the same values | 1 |
| `OTP_MAX_ATTEMPTS` | `3` | Wrong tries before a verification or reset code is invalid (doc 02 §2.8) | 1 |
| `SESSION_DAYS` / `PRIVILEGED_SESSION_HOURS` | `7` / `12` | Sliding session days; hours after sign-in for owner/admin/platform roles (doc 02 §2.8) | 1 |
| `SIGN_IN_MAX_FAILURES` / `SIGN_IN_WINDOW_MINUTES` / `SIGN_IN_MAX_PER_IP` | `5` / `15` / `30` | Failed sign-ins per account + IP per window (doc 02 §2.8); sign-ins per IP per window, any account (A10) | 1 |
| `SIGN_UP_MAX_PER_HOUR` | `20` | Owner sign-ups per client address per hour (A10) | 1 |
| `MFA_MAX_FAILURES` / `MFA_LOCKOUT_MINUTES` | `10` / `15` | Wrong TOTP/backup codes in a row before the second step locks, and the lock's length (NIST SP 800-63B) | 1 |
| `TRUSTED_PROXY_HOPS` | `0` | Proxies after the edge that append to `x-forwarded-for` (client address resolution in `proxy.ts`) | 1 |
| `INVITE_ACCEPT_MAX_ATTEMPTS` / `INVITE_ACCEPT_WINDOW_MINUTES` | `10` / `15` | Invitation acceptance attempts per client address within the window, counted in the database (identity-and-access-07) | 1 |
| `PAYMENT_PROVIDER` | `simulated` | `simulated` / `razorpay` | 6 |
| `PAYMENT_WEBHOOK_SECRET` | — (32+ characters; required in production and with `razorpay`) | HMAC secret for webhooks; unset elsewhere, the simulated provider uses a random per-process one | 6 |
| `ONLINE_PAYMENT_EXPIRY_MINUTES` | `30` (15–1440) | Minutes before an abandoned online payment is failed (the job runs 5 minutes later) | 6 |
| `PAYMENT_CLAIMS_MAX_PENDING` | `3` (1–20) | Pending payment claims per resident | 6 |
| `SETTLEMENT_EXPECTED_DAYS` | `3` (1–30) | Days before an unsettled online payment is listed for reconciliation | 6 |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | — | Test-mode keys; required when `PAYMENT_PROVIDER=razorpay`; `rzp_test_` prefix enforced | 6 |
| `APPROVAL_THRESHOLD_PAISE` | `2500000` | Second approver at/above ₹25,000 (doc 02 §2.10); billing adjustments and voids use it first | 5, 6, 7 |
| `JOB_RUNNER_SECRET` | — (32+ characters; required in production) | Bearer secret of `/api/jobs/run`; unset (development, test) makes the route 404 | 5 |
| `JOB_BATCH_SECONDS` | `40` (5–50) | Max work per runner call (< 60 s platform limit, doc 02 §2.4); a job's lease is twice this | 5 |
| `JOB_KICK_SECONDS` / `JOB_MAX_ATTEMPTS` | `10` (1–20) / `5` (1–20) | Longest the in-request kick works after a commit; attempts before a failing job is `dead` | 5 |
| `BILLING_CHUNK_SIZE` | `500` | Residents per billing transaction (doc 02 §2.4) | 5 |
| `IMPORT_MAX_ROWS` / `IMPORT_MAX_BYTES` / `IMPORT_MAX_UNCOMPRESSED_BYTES` / `IMPORT_CHUNK_ROWS` | `25000` / `5242880` / `52428800` / `1000` (1–5000) | Bulk import (F5): data rows per file, file size, uncompressed `.xlsx` size, rows per transaction | 12 |
| `DB_POOL_MAX` | `3` | Connections per compute instance (doc 02 §2.5) | 0 |
| `DB_STATEMENT_TIMEOUT_MS` | `10000` | Statement timeout; client abandons a hung query 1 s later, freeing the pool slot (doc 06 §6.3) | 0 |
| `MAIL_MAX_PER_SECOND` | `10` | Pacing of delivery-log email (doc 02 §2.7); built in communications part 1 | 11 |
| `ANNOUNCEMENT_MAX_RECIPIENTS` | `20000` | Most recipients of one announcement (above the 17,000-resident largest organisation, doc 02 §2.7) | 11 |
| `ANNOUNCEMENTS_PER_DAY` | `20` | New announcements per organisation per rolling 24 hours (counted in the database) | 11 |
| `ANNOUNCEMENT_EMAIL_BATCH` | `30` | Emails sent per send request (about 3 s at `MAIL_MAX_PER_SECOND`) | 11 |
| `MAIL_MAX_ATTEMPTS` | `5` | Send attempts before a delivery is given up (doc 05 §5.6) | 11 |
| `MAIL_DISPATCH_BATCH` | `30` | Deliveries one email dispatch job claims and sends (about 3 s at `MAIL_MAX_PER_SECOND`) | 11 |
| `DUES_REMINDER_OFFSETS` | `-3,0,3` | Reminder stages, days relative to the due date (1 to 5 distinct integers in -30..30) | 11 |
| `DUES_REMINDER_HOUR_UTC` | `4` | UTC hour from which the daily reminder job is created (09:30 in India) | 11 |
| `DUES_REMINDER_CATCH_UP_DAYS` | `2` | How many days late a missed stage may still be sent | 11 |
| `DUES_REMINDER_CHUNK` | `500` | Invoices per reminder sweep transaction | 11 |
| `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` | `30` | How far ahead an announcement may be scheduled | 11 |
| `SES_CONFIGURATION_SET` | unset | SES configuration set for delivery-log mail (events go to SNS) | 11 |
| `SES_EVENTS_TOPIC_ARN` | unset | The SNS topic `/api/mail/events` accepts; unset: the route is 404 | 11 |
| ~~`HOLD_HOURS`~~ | — | No environment variable: the default bed-hold expiry is the per-property `hold_hours` policy (default 48, feature 2, doc 02 §2.8), overridable per hold (1–720 h) (allocation-and-check-in) | 4 |
| `EXPORT_MAX_ROWS` | `250000` | Export cap (doc 02 §2.9) | 10 |
| `DASHBOARD_WINDOW_DAYS` | `7` (1–31) | Days ahead the arrivals metric looks, today included (A131) | 10 |
| `EXPORT_PDF_MAX_ROWS` | `2000` (1–10,000) | Most rows in a PDF report export (A137) | 10 |
| `EXPORT_KEEP_DAYS` | `7` (1–30) | Days a ready report export can be downloaded (A136) | 10 |
| `IMPORT_MAX_ROWS` / `IMPORT_CHUNK_SIZE` | `25000` / `1000` | Import cap / rows per commit transaction (doc 02 §2.9) | 12 |
| `PAGE_SIZE` / `MAX_PAGE_SIZE` | `20` / `100` | List pagination | 0 |
| `MAX_BEDS_PER_ROOM` | `20` | Most beds in one room, and the largest room type capacity (properties-and-inventory) | 2 |
| `DEMO_MODE` | `false` | `true`: "Try the demo as …" on `/sign-in` and `/api/auth/demo/sign-in` (404 when `false`); the demo organisation comes from `pnpm db:seed-demo` (identity-and-access-10; Amplify seeds it on deploy when `true`) | 1, 14 |

Doc 02 derives the defaults whose value matters (batch seconds, upload cap, page sizes).

## 9.6 Explicitly NOT building
- PRD FR-18…FR-41 (Phase 2, 3 and future).
- WhatsApp/SMS delivery (channel interface only), live payment settlement, KYC/e-sign/DigiLocker.
- Private RDS + NAT, SQS workers, RDS Proxy, a CDK stack beyond
  what release needs. Each is in `docs/tech-debt.md` with its trigger.
- Regional language translations (strings stay translatable; formatting is locale-aware).
