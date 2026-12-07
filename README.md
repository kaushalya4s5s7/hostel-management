<div align="center">

# Jostel

**One reliable record of beds, residents, dues and payments for hostels and paying-guest (PG) operators.**

Jostel is a multi-tenant SaaS covering the whole stay: setup, allocation, check-in, billing, payments,
maintenance, communication and checkout, with a mobile-first resident portal.

[Live app](https://main.d1szi60yyemdty.amplifyapp.com) ·
[Product requirements](docs/product/PRD.md) ·
[Decisions](docs/decisions/08-decisions.md) ·
[Specs](docs/specs/) ·
[How it was built](docs/harness/METHODOLOGY.md)

![Next.js 16.5](https://img.shields.io/badge/Next.js-16.5-black)
![React 19.3](https://img.shields.io/badge/React-19.3-149eca)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-336791)
![AWS Amplify](https://img.shields.io/badge/AWS-Amplify%20ap--south--1-ff9900)

<img src="docs/screenshots/overview.jpg" alt="The owner's overview: occupancy, sellable vacancy, arrivals, overdue dues and open tickets for the demo organisation" width="900">

</div>

> **Status (7 December 2026):** 98 of 111 tickets resolved. 12 of 15 features are complete, 3
> are partly built, and the release work is planned. It implements Phase 1 (FR-01 to FR-17) of
> the [PRD](docs/product/PRD.md). Try it without an account: open the live app and choose
> **Try the demo as** Owner, Admin, Warden, Accountant, Maintenance or Resident.

## Contents

- [The problem](#the-problem)
- [Product tour](#product-tour)
- [How a stay flows through the product](#how-a-stay-flows-through-the-product)
- [Deliverables and status](#deliverables-and-status)
- [Key decisions](#key-decisions)
- [How this was built](#how-this-was-built)
- [Stack](#stack) · [Run and test](#run-and-test) · [Deploy](#deploy-stage-0-ap-south-1) · [Configuration](#configuration)

## The problem

Hostel and PG operators run on spreadsheets, paper registers and messaging groups. That
produces four recurring failures, and each one shaped a part of this product:

| What goes wrong today | What the product does about it |
| --- | --- |
| The same bed is promised to two people | A bed has at most one active stay. The database itself refuses the second one, even when two staff click at once |
| Dues are missed, and nobody agrees on who paid what | Invoices are generated per cycle, payments are allocated oldest-due-first, and every rupee is in a ledger that is never edited |
| Deposits are disputed at checkout | Deposits are tracked apart from income, and deductions and refunds need an approval trail |
| Nobody knows who changed something, or who is responsible | Every change writes an audit entry; maintenance tickets have an owner, a timeline and a history that cannot be deleted |

It is built for private hostels and PGs of roughly 30 to 300 beds, with one organisation able to
run several properties and each organisation's data kept strictly apart from every other's.

## Product tour

All screenshots are of the demo organisation (sample data), taken from the running app.

### Properties, rooms and beds

<table>
<tr>
<td width="50%"><img src="docs/screenshots/occupancy-board.jpg" alt="Occupancy board with every bed's state"><br><sub><b>Occupancy board.</b> Every bed with its state (vacant, reserved, occupied, cleaning, maintenance, blocked), and physical against sellable counts.</sub></td>
<td width="50%"><img src="docs/screenshots/rooms-and-rates.jpg" alt="Room types with dated rate cards"><br><sub><b>Room types and rates.</b> Rent and deposit are dated rate cards, so a price change never rewrites an old invoice.</sub></td>
</tr>
</table>

### Residents and allocation

<table>
<tr>
<td width="50%"><img src="docs/screenshots/residents.jpg" alt="Residents list"><br><sub><b>Residents.</b> Profiles with duplicate review, private ID documents and verification.</sub></td>
<td width="50%"><img src="docs/screenshots/resident-profile.jpg" alt="A resident's page"><br><sub><b>One resident.</b> Stays, holds, documents, charges and the statement in one place.</sub></td>
</tr>
</table>

### Billing and payments

<table>
<tr>
<td width="50%"><img src="docs/screenshots/billing.jpg" alt="Billing section"><br><sub><b>Billing.</b> A cycle run per property and period, previewed first, safe to repeat.</sub></td>
<td width="50%"><img src="docs/screenshots/invoice-pdf.png" alt="An invoice PDF with a prorated first period"><br><sub><b>Invoice PDF.</b> The first period is prorated to the paisa (8 of 30 days), with gap-free numbers.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/payments.jpg" alt="Payments list"><br><sub><b>Payments.</b> Cash, bank transfer, UPI and online; receipts, reversals and claims waiting for review.</sub></td>
<td width="50%"><img src="docs/screenshots/reconciliation.jpg" alt="Reconciliation page"><br><sub><b>Reconciliation.</b> Money that does not yet match a settlement is listed until someone resolves it.</sub></td>
</tr>
</table>

### Operations

<table>
<tr>
<td width="50%"><img src="docs/screenshots/maintenance.jpg" alt="Maintenance queue"><br><sub><b>Maintenance.</b> Emergency first, with assignment, a status timeline, photos and reopen.</sub></td>
<td width="50%"><img src="docs/screenshots/announcements.jpg" alt="Announcements"><br><sub><b>Announcements.</b> Sent to chosen properties and roles, with a delivery log per recipient.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/reports.jpg" alt="Reports"><br><sub><b>Reports.</b> A drill-down per dashboard metric, exported as CSV, Excel or PDF.</sub></td>
<td width="50%"><img src="docs/screenshots/import-batch.jpg" alt="An import batch"><br><sub><b>Bulk import.</b> Upload, map columns, dry run every row, then commit; bad rows are listed, never half-saved.</sub></td>
</tr>
</table>

### Resident portal (phone size)

<table>
<tr>
<td width="25%"><img src="docs/screenshots/portal-home.jpg" alt="Portal home"></td>
<td width="25%"><img src="docs/screenshots/portal-invoices.jpg" alt="Portal invoices"></td>
<td width="25%"><img src="docs/screenshots/portal-payments.jpg" alt="Portal payments"></td>
<td width="25%"><img src="docs/screenshots/portal-complaints.jpg" alt="Portal complaints"></td>
</tr>
<tr>
<td><sub><b>Home.</b> Their bed, rent and open complaints.</sub></td>
<td><sub><b>Invoices.</b> Their own, with PDFs.</sub></td>
<td><sub><b>Payments.</b> Receipts and statement.</sub></td>
<td><sub><b>Complaints.</b> Raise and follow a ticket.</sub></td>
</tr>
</table>

### Real email, through Amazon SES

These two were delivered by the deployed app to a real inbox: a staff invitation and a
password reset code. (The invitation link is blanked in the screenshot because it is a live
credential for seven days.)

<table>
<tr>
<td width="50%"><img src="docs/screenshots/email-invitation.jpg" alt="Staff invitation email delivered through Amazon SES"><br><sub><b>Staff invitation.</b> A role-specific link that expires in 7 days.</sub></td>
<td width="50%"><img src="docs/screenshots/email-password-reset.jpg" alt="Password reset code email delivered through Amazon SES"><br><sub><b>Password reset.</b> A six-digit code, valid for 10 minutes and three tries.</sub></td>
</tr>
</table>

## How a stay flows through the product

```mermaid
flowchart LR
  A[Owner signs up<br>14-day trial] --> B[Properties, rooms,<br>beds, rate cards]
  B --> C[Add or import<br>residents]
  C --> D[Hold a bed,<br>then assign]
  D --> E[Check-in<br>billing starts]
  E --> F[Cycle run<br>issues invoices]
  F --> G[Payment<br>cash, UPI, online]
  G --> H[Receipt and<br>ledger entry]
  H --> F
  E --> I[Complaints and<br>maintenance]
  E --> J[Notice and exit]
  J --> K[Inspection, deductions,<br>approval, refund]
```

1. **Set up.** An owner signs up, adds a property, its blocks and floors, room types with rate
   cards, then rooms and beds. Staff are invited by email with a role and the properties they
   may see.
2. **Bring people in.** Residents are added one by one or imported from CSV or Excel with a dry
   run. A resident gets an invitation and finishes their own registration in the portal.
3. **Allocate.** Staff hold a bed (the hold expires by itself), then assign it with an agreed
   rate, deposit and billing cycle. Check-in records house rules, keys and the billing start.
4. **Bill and collect.** A cycle run issues one invoice per resident per period. Payments are
   recorded by staff or made online; each is allocated to the oldest dues first, gets a receipt
   and is posted to the ledger. Reminders go out before, on and after the due date.
5. **Run the building.** Residents raise complaints from their phone; staff triage, assign and
   close them. Announcements reach chosen properties and roles.
6. **Leave.** A notice leads to an exit date. Inspection, deductions, approval and the deposit
   refund are the part still being built (see below).

## Deliverables and status

What the assignment asked for:

| Asked for | Where it is |
| --- | --- |
| Next.js for frontend and backend | One Next.js 16.5 application: App Router pages, server actions and route handlers |
| A CSS component library | Tailwind CSS 4 with shadcn/ui |
| A public live link | https://main.d1szi60yyemdty.amplifyapp.com (AWS Amplify, Mumbai), with one-click demo roles |
| A public GitHub repository | https://github.com/kaushalya4s5s7/hostel-management |
| A working product, not a UI prototype | Real PostgreSQL, real email (SES), private file storage (S3), background jobs, payments in test mode |
| Effective use of AI tools, in clear phases | [How this was built](#how-this-was-built): design, spec, tickets, one gate, independent review |
| Testing, including edge cases | 216 test files and over 2,500 tests on a real PostgreSQL, plus 15 Playwright suites |

The PRD's Phase 1, requirement by requirement. Each feature has a spec with numbered acceptance
criteria in [`docs/specs/`](docs/specs/) and tickets with their progress in
[`docs/plans/`](docs/plans/); `python3 scripts/plan.py status` prints every ticket.

| PRD requirement | Feature | Tickets | State |
| --- | --- | --- | --- |
| FR-01 Organisation and multi-property setup | Properties and inventory | 5/5 | Done |
| FR-02 Room and bed inventory | Properties and inventory | 5/5 | Done |
| FR-03 Bed allocation and transfer | Allocation and check-in | 6/6 | Done |
| FR-04 Resident onboarding and documents | Residents | 5/5 | Done |
| FR-05 Bulk migration and opening balances | Bulk import | 5/6 | Left: occupancy, deposits and advances in an import |
| FR-06 Check-in and resident history | Allocation and check-in | 6/6 | Done |
| FR-07 Recurring billing and invoices | Billing | 7/7 | Done |
| FR-08 Payments and receipts | Payments and ledger | 6/6 | Done (simulated provider and Razorpay test mode; no live money) |
| FR-09 Reconciliation and resident ledger | Payments and ledger | 6/6 | Done |
| FR-10 Notice, checkout and deposit settlement | Checkout and settlement | 2/6 | Notice and exit done. Left: inspection, deductions, approval, refund |
| FR-11 Expenses and basic finance reports | Dashboard and reports | 5/5 | Part 1 done; the finance report is planned as part 2 |
| FR-12 Maintenance and complaints | Maintenance | 5/5 | Done |
| FR-13 Announcements and reminders | Communications, parts 1 and 2 | 10/10 | Done |
| FR-14 Staff and task access | Identity and access, Maintenance | 12/12 | Done |
| FR-15 Resident portal and documents | Resident portal | 4/6 | Left: paying dues online from the portal; final sweep |
| FR-16 Operational dashboard and reporting | Dashboard and reports | 8/8 | Done: command centre, lists, expenses, exports, departures and the finance report |
| FR-17 Platform subscriptions and support | Subscriptions and support, parts 1 and 2 | 9/9 | Done |
| Non-functional (security, backup, monitoring) | Foundation, Release | 11/17 | Foundation done (11/11). Release planned (0/6): production hardening, demo reset, live end-to-end run |

<details>
<summary><b>What works today, feature by feature</b> (the long version)</summary>

- **Accounts and access** (identity-and-access): sign-up, sign-in with optional two-step, staff
  invitations, roles and the permission matrix, the management shell and the resident portal shell.
- **Properties and inventory** (properties-and-inventory): properties with policies and staff
  property scopes, blocks and floors, room types with rate cards, rooms and beds, bed conditions
  (`bedAllocatable` for allocation), the occupancy board with physical and sellable counts, archive
  instead of delete.

- **Residents** (residents): resident profiles with duplicate review, private document storage
  (S3 in production) with ID verification by owner and admin, a resumable invitation and
  three-step self-onboarding in the resident portal, and demo data (a property, 30 beds, 8
  residents) for the demo organisation.
- **Allocation and check-in** (allocation-and-check-in): bed holds that expire by themselves
  (lazy, per-property `hold_hours`), assigning a bed with an agreed rate, deposit and billing
  cycle, cancel, check-in (house rules, keys, billing start date, once) and transfer with an
  effective date, reason and rate. Two exclusion constraints in Postgres give one winner under
  any race; the board shows Reserved and Occupied; the resident's page lists every stay and
  hold, and the portal home shows their own bed.
- **Maintenance** (maintenance): tickets raised by staff or by residents from the portal, a queue
  (emergency first) with assignment and responsible team, a status timeline with close and
  reopen, append-only history, JPEG/PNG/WebP photos, emergency email to the property's managers,
  staff tasks with "My work" for maintenance, and demo tickets and tasks.
- **Dashboard and reports** (dashboard-and-reports): the Overview's command centre (occupancy, sellable vacancy, arrivals, overdue dues, open tickets; per-role, one snapshot), a drill-down list per metric under Reports, expenses with receipts, and CSV, Excel and PDF report exports as jobs (Your exports). Part 2 adds departures (tile, list, export) and the finance report at Reports → Finance report: income billed, money received, dues, deposits and expenses for a date range and a property, with a CSV, Excel or PDF export.
- **Checkout and settlement** (checkout-and-settlement): a resident gives notice in the portal
  ("Moving out" on Profile) or staff record it; physical exit ends the stay, turns the bed to
  Cleaning and bills or credits the last days; the room inspection, itemised deductions with
  evidence files and live figures (deposit held, dues offset, credit due, refundable balance); a
  resident can dispute; a second person approves at or above the threshold, which posts the
  deductions and the dues offset; one refund per settlement. Demo: a notice, a settlement waiting
  for approval and a refunded one (no new configuration keys).
- **Billing** (billing): a job runner and outbox (`POST /api/jobs/run`, a bounded kick after a
  request, `pnpm jobs:run`), the cycle run for a property and period (monthly, quarterly,
  semester and annual stays; proration to the paisa; deposit invoices; chunked, resumable and
  safe to repeat; a preview first), charge templates and recurring stay charges with effective
  dates, ad-hoc invoices, gap-free invoice numbers, adjustments and voids with a second approver
  above `APPROVAL_THRESHOLD_PAISE`, automatic credits when a transfer ended a stay after it was
  billed, late fees from a job, a ledger that is append-only and sums to zero in Postgres,
  invoice PDFs (private, presigned), the staff Billing section and the resident's Invoices in
  the portal. Emergency email now goes through the outbox. Payments, reminders and invoice
  notifications come with their features.
- **Payments and ledger** (payments-and-ledger): offline payments recorded by staff (cash, bank
  transfer, UPI) with a live allocation preview, oldest-due-first allocation, partial payments
  and advance credit that later invoices use, gap-free receipts with a PDF, reversal, a resident
  statement, online payments through a simulated provider or Razorpay test mode (signed
  webhooks, duplicates create one payment, an expiry job), resident payment claims with proof
  review, provider settlements with fees, a reconciliation page of unmatched money, and the
  resident's Payments page in the portal. No refunds and no live payments.
- **Communications** (communications, part 1): announcements to chosen properties and roles with
  a live audience preview, an inbox with an unread count for staff and for residents in the
  portal, one email per recipient sent in small batches with a delivery log (counts by status,
  failures with a reason, retry), notification preferences with essential and optional channels
  (announcement email on by default with opt-out, urgent ones always sent), in-app notices for
  ticket changes, and demo announcements. Part 2: email goes out through the job outbox with automatic
  retry of temporary failures, a daily dues reminder sweep (3 days before, on and 3 days after a
  due date, once per invoice and stage, stopped when nothing is left to pay, reminder email
  optional), a reminder log and retry for finance staff, announcements scheduled for later, and
  SES bounces and complaints marked on the delivery log.
- **Subscriptions and support** (subscriptions-and-support, part 1): plans with quotas checked
  atomically on every property and bed write, a 14-day trial, a grace period and then read-only
  mode (nothing is hidden or deleted), a Plan and usage page and status banner, a platform
  console (plans, trials, renewal, status), support cases, and time-limited, audited,
  read-only support access granted by the owner.
- **Organisation export and account closure** (subscriptions-and-support, part 2): an owner downloads
  one zip of CSV files with every record (also while read-only or closed), can close the account and
  reopen it within 30 days; afterwards a platform admin purges it (files deleted, personal data
  anonymised, audit trail kept). Every tenant table is classified for export and purge in a registry
  a test keeps complete.
- **Bulk import** (bulk-import, part 1): an owner or admin uploads a CSV or Excel file of rooms and
  beds or of residents (an accountant: opening balances only), maps the columns, sees every row
  checked in a dry run that writes nothing, decides each possible duplicate, and commits in chunks
  through the job runner. The same file never imports twice, bad rows are isolated and listed in a
  downloadable report, and opening dues carry their source and must match the totals the person
  confirms from the old system. Templates per kind (CSV and Excel). The demo has one committed
  residents batch and one validated rooms batch.
- **Landing page** (landing-redesign): a premium public `/` with a feature showcase, plans (indicative), FAQ and
  footer; own fonts, self-hosted photos and a scoped palette, light and dark.

</details>

### Typeface

The interface asks for **Gellix** first and uses it where it is installed on the reader's
computer; no Gellix font file is shipped or stored in this repository (it is a commercial
typeface, used here for the demo only). Everyone else sees **Figtree** (SIL Open Font Licence),
which is self-hosted. Instrument Serif appears on two italic lines only: the landing hero and the
sign-in photograph.

## Key decisions

All 28 decisions, with the alternatives rejected, are in
[`docs/decisions/08-decisions.md`](docs/decisions/08-decisions.md). The ones that shape the product:

| Decision                                                                   | Why                                                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Tenant isolation in two layers: scoped queries and Postgres row-level security (ADR-005) | A bug in one layer cannot leak another organisation's data; a foreign id is a 404           |
| Money as integer paise in an append-only ledger that sums to zero (ADR-006) | No rounding errors; history is never rewritten, corrections are new entries                  |
| Bed allocation guarded by a Postgres exclusion constraint (ADR-007)         | Two people assigning the same bed at once: the database lets exactly one win                 |
| An idempotency key on every retryable write (ADR-008)                       | A double click or a repeated webhook never creates a second payment or invoice              |
| Payment provider behind an adapter: simulated and Razorpay test mode (ADR-009) | The whole payment flow is testable without real money                                     |
| Background work through a database outbox and a job runner (ADR-010, ADR-023) | An email or job is sent only if its transaction commits; no extra infrastructure           |
| Second approver for adjustments and refunds above a threshold (ADR-006)     | One person cannot both raise and approve a money correction                                  |
| Files in private S3 with short-lived presigned links (ADR-011)              | ID proofs are never public and never pass through the app server                             |
| One Next.js application with enforced layers, not services (ADR-001)        | Simple to deploy and reason about; `dependency-cruiser` keeps business rules out of pages    |
| Tests on a real PostgreSQL (ADR-014)                                        | Constraints, row-level security and races are tested where they actually run                 |

## How this was built

Built with Claude Code, in phases, with a gate between each. The AI wrote the code; the
process decided what it was allowed to call done.

1. **Design first.** Requirements, API contract, data model and decisions were written and
   approved before any feature code ([`docs/design/`](docs/design/), six documents).
2. **A spec per feature.** Each of the 19 specs lists behaviour, edge cases and numbered
   acceptance criteria (AC1, AC2, …), and records every open question with the decision taken.
3. **Small tickets.** A spec is cut into tickets with dependencies (111 in all). One ticket is
   one slice of working behaviour: claim it, write the failing test tagged with its AC, write
   the code, commit, mark it resolved, note progress.
4. **One definition of done.** `scripts/verify.sh` runs format, lint, types, architecture
   rules, doc checks, migration drift and the tests. A commit needs `verify: GREEN`; hooks
   block skipped or deleted tests.
5. **Independent review.** A read-only reviewer agent compares each slice with its spec, and
   an evaluator agent tests the running app through the browser per role.
6. **Mistakes become rules.** Every mistake is logged with its permanent fix (a test, a hook
   or a rule): 78 entries in [`docs/harness/retro-log.md`](docs/harness/retro-log.md).
7. **Parallel tracks.** Independent features were built at the same time in separate git
   worktrees, each with its own test database, port and reserved migration numbers, then
   merged in a fixed order ([`docs/plans/PARALLEL.md`](docs/plans/PARALLEL.md)).

Tests: 216 unit and integration test files (over 2,000 tests, on a real PostgreSQL, not
mocks) and 15 Playwright suites, including accessibility scans and a 320 px layout.

The process is [`docs/harness/METHODOLOGY.md`](docs/harness/METHODOLOGY.md); the current
status is [`docs/PIPELINE.md`](docs/PIPELINE.md); a map of all docs is
[`docs/README.md`](docs/README.md).

## Stack

Next.js 16.5 (App Router, server actions) · React 19.3 · TypeScript (strict) · PostgreSQL 16 ·
Tailwind CSS 4 + shadcn/ui · Vitest · Playwright · AWS Amplify Hosting in Mumbai (`ap-south-1`)
with RDS, S3, SES and EventBridge Scheduler. Every choice is justified in
[`docs/decisions/08-decisions.md`](docs/decisions/08-decisions.md).

## Run and test

Requirements: Node.js 24, pnpm 9 (`corepack enable`), Python 3 (harness scripts), Docker.

```bash
scripts/init.sh        # install dependencies, activate the pre-commit gate
pnpm db:up             # Postgres 16 in Docker on 127.0.0.1:5433 (hostel, hostel_test)
cp .env.example .env.local   # then fill in the URLs below
pnpm db:bootstrap      # create the migrator and app_rw roles (DATABASE_ADMIN_URL)
pnpm db:migrate        # apply drizzle/ migrations as migrator (MIGRATION_DATABASE_URL)
pnpm dev               # http://localhost:3000
scripts/verify.sh      # the definition of done: prints "verify: GREEN"
pnpm test:e2e          # Playwright on a production build (resets hostel_test first)
```

## Deploy (Stage 0, `ap-south-1`)

Amplify Hosting builds `main` with [`amplify.yml`](amplify.yml): install, migrate as `migrator`,
build. Resources (created with the AWS CLI for the walking skeleton; CDK in feature `release`, TD18):

| Resource | Name | Notes |
|---|---|---|
| RDS PostgreSQL 16.16 | `hostel-db` (`db.t4g.micro`, 20 GB gp3, encrypted, deletion protection) | Public endpoint, TLS only (TD1); parameter group `hostel-pg16`: `rds.force_ssl=1`, TLS ≥ 1.2, connection logging |
| Security group | `hostel-rds` | 5432 from anywhere (Amplify egress IPs aren't fixed, doc 10 §10.8.1) |
| Secrets Manager | RDS-managed master secret; `hostel/prod/migration-url`, `hostel/prod/database-url` | URLs end in `sslmode=verify-full`; random 64-hex passwords; never in the repo or the Amplify console |
| Amplify app | `hostel-management` (`d1szi60yyemdty`, `WEB_COMPUTE`, branch `main`, auto-build) | Repository connected through the Amplify GitHub App; app env var `MAIL_FROM` (not a secret) |
| IAM role | `hostel-amplify-service` | Amplify build/SSR: read the `hostel/prod/*` secrets (incl. `hostel/prod/better-auth-secret` for feature 1), write `/aws/amplify/*` logs |
| SES | sender identity for `MAIL_FROM`; production access requested 2026-12-07 | Account suppression list on for bounces and complaints |

Roles were bootstrapped once with `scripts/db/bootstrap.ts` over verified TLS using the master
secret. TLS uses the pinned RDS CAs in `src/server/db/rds-ca.ts` (not a CA file: the deployed
bundle may not contain one). Check a deployment with `scripts/smoke.sh <url>` (AC18).

To rotate an app password: `ALTER ROLE app_rw PASSWORD …` as the master user, update
`hostel/prod/database-url`, redeploy.

## Configuration

Every environment variable is listed in doc 09 §9.5 and, once used, in `.env.example`
(names only, no values). Secrets live in Amplify environment secrets / AWS Secrets Manager,
never in the repository.

<details>
<summary><b>Every environment variable</b></summary>

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | Postgres connection as `app_rw`; `sslmode=verify-full` in production |
| `MIGRATION_DATABASE_URL` | tooling | Postgres as `migrator` (owns the schema); used by `pnpm db:migrate` |
| `DATABASE_ADMIN_URL`, `MIGRATOR_PASSWORD`, `APP_RW_PASSWORD` | tooling | `pnpm db:bootstrap` creates and verifies the two roles; all three required |
| `BETTER_AUTH_SECRET` | required | Signs session cookies (ADR-004); 32+ random characters, e.g. `openssl rand -base64 32`; Secrets Manager `hostel/prod/better-auth-secret` in production |
| `BETTER_AUTH_URL` | required in production | The app's public origin, e.g. `http://localhost:3000` locally |
| `APP_ENV` | `development` | `development` / `test` / `production` |
| `LOG_LEVEL` | `info` | `fatal` … `trace` |
| `DB_POOL_MAX` | `3` | Connections per compute instance (doc 02 §2.5) |
| `DB_STATEMENT_TIMEOUT_MS` | `10000` | Statement timeout; a hung database frees its pool slot |
| `PAGE_SIZE` / `MAX_PAGE_SIZE` | `20` / `100` | List pagination |
| `MAX_BEDS_PER_ROOM` | `20` | Most beds in one room, and the largest room type capacity (properties-and-inventory) |
| `MAIL_BACKEND` | `capture` | `capture` (kept in the database, read at `/dev/mailbox`) / `ses`; must be `ses` in production |
| `MAIL_FROM` | required when `ses` | Sender address for Amazon SES (a verified identity) |
| `OTP_VALID_MINUTES` | `10` | Minutes a verification or reset code stays valid (doc 02 §2.8) |
| `INVITATION_VALID_DAYS` | `7` | Days a staff invitation link stays valid (doc 02 §2.8) |
| `OTP_MAX_ATTEMPTS` | `3` | Wrong tries before a verification or reset code is invalid (doc 02 §2.8) |
| `SESSION_DAYS` | `7` | Sliding session lifetime in days (doc 02 §2.8) |
| `PRIVILEGED_SESSION_HOURS` | `12` | Owner/admin/platform sessions end this many hours after sign-in, however active |
| `SIGN_IN_MAX_FAILURES` / `SIGN_IN_WINDOW_MINUTES` | `5` / `15` | Failed sign-ins per account + IP in the window, then 429 with `Retry-After` |
| `SIGN_IN_MAX_PER_IP` | `30` | Sign-in requests per client address in the same window, any account |
| `SIGN_UP_MAX_PER_HOUR` | `20` | Owner sign-ups per client address per hour (`RATE_LIMITED`) |
| `MFA_MAX_FAILURES` / `MFA_LOCKOUT_MINUTES` | `10` / `15` | Wrong TOTP or backup codes in a row (any challenge, any address) before the account's second step locks, and for how long |
| `TRUSTED_PROXY_HOPS` | `0` | Proxies after CloudFront that append to `x-forwarded-for`; the client address is that many entries from the right (KD4) |
| `INVITE_ACCEPT_MAX_ATTEMPTS` / `INVITE_ACCEPT_WINDOW_MINUTES` | `10` / `15` | Invitation acceptance attempts per client address within the window (counted in the database) |
| `STORAGE_BACKEND` | `local` | `s3` stores documents in the private bucket `S3_BUCKET`; `local` keeps them in `.storage/` (dev and test). Production refuses anything but `s3` (residents) |
| `S3_BUCKET` / `AWS_REGION` | — / `ap-south-1` | The private documents bucket (required with `STORAGE_BACKEND=s3`) and its region |
| `TRIAL_DAYS` | `14` | Length of the trial a new organisation starts on (Professional) (subscriptions-and-support) |
| `GRACE_DAYS` | `7` | Days after a trial or paid period ends before the organisation becomes read-only |
| `SUPPORT_ACCESS_MAX_HOURS` | `72` | Longest a support access grant may last |
| `ORG_EXPORT_MAX_ROWS` | `500000` | Most rows an organisation export will write; above it the request is refused (`TOO_MANY_ROWS`, contact support) |
| `ORG_EXPORT_BUDGET_SECONDS` | `40` (5 to 50) | Longest an organisation export may run in the request, below the 60 s platform limit; then it fails with `timeout` |
| `ORG_EXPORT_MAX_PER_DAY` | `5` | Organisation export requests per organisation per 24 hours (`RATE_LIMITED`) |
| `CLOSURE_RETENTION_DAYS` | `30` (7 to 365) | Days between closing an account and its data being purged; the owner can reopen until then |
| `ORG_EXPORT_KEEP_DAYS` | `7` | Days a finished organisation export stays downloadable; its file is deleted at the owner's next export |
| `MAX_UPLOAD_BYTES` | `5242880` | Largest document upload (5 MB), enforced in the presigned POST policy |
| `TICKET_MAX_PHOTOS` | `3` | Most photos on one maintenance ticket (maintenance) |
| `TICKET_REOPEN_DAYS` | `7` | Days after a ticket is resolved or closed during which it can be reopened (maintenance) |
| `JOB_RUNNER_SECRET` | — (32+ characters; required in production) | Bearer secret of `POST /api/jobs/run`, the scheduler's call; unset makes the route 404 (billing) |
| `JOB_BATCH_SECONDS` | `40` | Longest one runner call works, 5–50 seconds; a claimed job is leased for twice this |
| `JOB_KICK_SECONDS` | `10` | Longest the in-request kick works after a commit that enqueued jobs, 1–20 seconds |
| `DASHBOARD_WINDOW_DAYS` | `7` (1–31) | Days ahead the arrivals metric looks, today included (dashboard-and-reports) |
| `EXPORT_MAX_ROWS` | `250000` | Most rows in one report export; above it the request is refused (`TOO_MANY_ROWS`) |
| `EXPORT_PDF_MAX_ROWS` | `2000` (1–10,000) | Most rows in a PDF report export; above it, use CSV or Excel |
| `EXPORT_KEEP_DAYS` | `7` (1–30) | Days a ready report export can be downloaded |
| `APPROVAL_THRESHOLD_PAISE` | `2500000` | An adjustment or void at or above this amount (₹25,000) needs a second approver; 0 sends every correction to approval (billing) |
| `BILLING_CHUNK_SIZE` | `500` | Residents billed per transaction in a cycle run, 1–2000 (billing) |
| `IMPORT_MAX_ROWS` | `25000` | Most data rows in one import file, 1–100000; more fails the batch `TOO_MANY_ROWS` (bulk-import) |
| `IMPORT_MAX_BYTES` | `5242880` | Largest import file (5 MB), 1024–52428800 (bulk-import) |
| `IMPORT_MAX_UNCOMPRESSED_BYTES` | `52428800` | Largest an `.xlsx` may uncompress to (50 MB); a bigger one is refused before parsing (bulk-import) |
| `IMPORT_CHUNK_ROWS` | `1000` | Import rows staged, validated or committed per transaction, 1–5000 (bulk-import) |
| `JOB_MAX_ATTEMPTS` | `5` | Attempts before a failing job is `dead`, 1–20 (backoff `min(2^attempts, 60)` minutes) |
| `PAYMENT_PROVIDER` | `simulated` | `simulated` (a built-in hosted checkout, no real money) or `razorpay` (test mode; needs the keys below) (payments) |
| `PAYMENT_WEBHOOK_SECRET` | — (32+ characters; required in production, and when `PAYMENT_PROVIDER=razorpay`) | HMAC secret of the provider webhooks; unset outside production, the simulated provider signs with a random per-process secret (payments) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | — | Razorpay test-mode keys; required with `PAYMENT_PROVIDER=razorpay`, and the id must start with `rzp_test_` (payments) |
| `ONLINE_PAYMENT_EXPIRY_MINUTES` | `30` | Minutes before an abandoned online payment is failed, 15–1440 (payments) |
| `PAYMENT_CLAIMS_MAX_PENDING` | `3` | Most payment claims one resident may have waiting for review, 1–20 (payments) |
| `SETTLEMENT_EXPECTED_DAYS` | `3` | Days after which a succeeded online payment with no settlement is listed on the reconciliation page, 1–30 (payments) |
| `DEMO_MODE` | `false` | `true` shows "Try the demo as …" on `/sign-in` and opens `/api/auth/demo/sign-in` (else 404); seed the accounts first with `pnpm db:seed-demo` (it also adds the demo property, 30 beds, 8 residents, and a live hold, two expected arrivals four checked-in stays, and maintenance tickets and tasks, once; and three billing runs with deposits, a prorated first invoice, the transfer's credit, one adjustment, one correction waiting for approval and one late fee; and payments: a cash payment, a partial UPI payment, an advance a later invoice used, an online payment with its settlement, a reversal and a pending claim. Sign in as the demo resident and use Pay now: the simulated checkout takes no real money) |
| `DEMO_RETIRED_KEEP_DAYS` | `7` (1 to 90) | Days a retired demo organisation is kept after the nightly reset (`POST /api/demo/reset`, `pnpm demo:reset`) before it is purged |
| `ANNOUNCEMENT_MAX_RECIPIENTS` | `20000` | Most recipients of one announcement; above it the publish is refused `AUDIENCE_TOO_LARGE` (communications) |
| `ANNOUNCEMENTS_PER_DAY` | `20` | New announcements per organisation per rolling 24 hours; the next is `RATE_LIMITED` (communications) |
| `ANNOUNCEMENT_EMAIL_BATCH` | `30` | Emails sent per send request, claimed with a lease (about 3 s at the rate below) (communications) |
| `MAIL_MAX_PER_SECOND` | `10` | Pacing of delivery-log email (communications; doc 02 §2.7) |
| `MAIL_MAX_ATTEMPTS` | `5` | Send attempts before a failed email delivery is given up and no longer re-queued by a retry (communications) |
| `MAIL_DISPATCH_BATCH` | `30` | Deliveries one email dispatch job sends per run (communications part 2) |
| `DUES_REMINDER_OFFSETS` | `-3,0,3` | Reminder stages: days relative to the due date, 1 to 5 distinct integers in -30..30 (communications part 2) |
| `DUES_REMINDER_HOUR_UTC` | `4` | UTC hour from which the daily reminder job is created (09:30 in India) |
| `DUES_REMINDER_CATCH_UP_DAYS` | `2` | How many days late a missed reminder stage may still be sent |
| `DUES_REMINDER_CHUNK` | `500` | Invoices per reminder sweep transaction |
| `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` | `30` | How far ahead an announcement may be scheduled |
| `SES_CONFIGURATION_SET` | unset | SES configuration set for delivery-log mail, whose events go to SNS (optional) |
| `SES_EVENTS_TOPIC_ARN` | unset | The SNS topic `POST /api/mail/events` accepts; unset: the route is 404 (optional) |

The app validates these at start-up (`src/server/env.ts`) and stops with a message naming the
bad variable, never its value.

Local values for the compose database: `DATABASE_URL=postgres://app_rw:app_rw@127.0.0.1:5433/hostel`,
`MIGRATION_DATABASE_URL=postgres://migrator:migrator@127.0.0.1:5433/hostel`,
`DATABASE_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5433/hostel`,
`MIGRATOR_PASSWORD=migrator`, `APP_RW_PASSWORD=app_rw` (local-only credentials).
Tests use `hostel_test` and reset it on every run (`TEST_DATABASE_ADMIN_URL` overrides it in CI).

</details>
