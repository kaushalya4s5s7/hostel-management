---
type: spec
feature: dashboard-and-reports
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/dashboard-and-reports/
adrs: [ADR-005, ADR-006, ADR-008, ADR-011, ADR-016, ADR-019, ADR-022, ADR-023, ADR-024]
requirements: [F11.1, F11.2, F11.3, F16.1, F16.2, N1, N5, N6]
---

# Spec: Dashboard and reports (part 1)

## Problem and why now
An owner opens the app in the morning and wants to know five things without visiting five
screens: how full the hostel is, how many beds can be let today, who arrives this week, who is
behind on dues and what is broken. Today the Overview page shows only property and bed counts.
The office also keeps expenses in a notebook, with receipts in a drawer, so nobody can say what
a property costs to run. PRD FR-16 asks for occupancy, available sellable beds, arrivals,
departures, overdue dues and open tickets, with filters and CSV/Excel/PDF exports. Its AC:
"dashboard counts match detail lists and exports; maintenance beds excluded from sellable
vacancy". FR-11 asks for expenses (category, vendor, receipt, property) and finance reports
(collections, dues, deposits, income, expenses; cash and accrual; deposits never revenue).

Every source the command centre reads exists now, except two:
- beds and conditions (feature 2), stays, holds and expected arrivals (feature 4);
- invoices, adjustments and the `amountDue` seam (feature 5);
- tickets (feature 8);
- **not yet:** payments, allocations and receipts (feature 6, `payments-and-ledger`), and
  notices and physical exits (feature 7, `checkout-and-settlement`). Both are being specified in
  parallel.

So this feature is split, like communications:
- **Part 1 (this spec):** the command centre without departures; expenses with receipts; report
  exports (CSV, Excel, PDF) for every part 1 list.
- **Part 2 (after features 6 and 7 merge):** departures; the finance report (cash and accrual,
  deposits apart from revenue). The metric definitions are fixed below so part 2 does not
  reopen them.

It is fixed when:
- an owner signs in and sees occupancy, sellable vacancy, arrivals, overdue dues and open
  tickets for their properties, and every number opens a list with exactly that many rows;
- an export of that list (CSV, Excel or PDF) has exactly those rows;
- an accountant records an expense with its receipt photo, and finds both later;
- a warden never sees money, and an accountant never sees ticket details.

Words (GLOSSARY, additions in ticket 05):
- The **command centre** is the metrics part of the Overview page. _Avoid_: dashboard (in
  code), home.
- A **metric** is one number on it; its **drill-down** is the list it counts.
- An **expense** is money the organisation spent for a property (category, vendor, amount,
  date, mode, optional receipt). _Avoid_: cost, bill, purchase.
- An expense **receipt** is the vendor's proof (a `documents` row of kind `receipt`). It is not
  a payment receipt (feature 6).
- A **report export** is one generated file (CSV, Excel or PDF) of one report with its filters,
  downloaded through a short-lived link. _Avoid_: download, dump. It is not the organisation
  export (F17).
- **Overdue**: an invoice past its due date with an amount due above 0.

## Scope
### Part 1 (this spec)
- **In:**
  - the command centre on the Overview page: occupancy, sellable vacancy, arrivals, overdue
    dues, open tickets; a property filter; the as-of time;
  - one drill-down list per metric under a new **Reports** section, 20 per page, with the same
    filter;
  - per-metric visibility by role;
  - expenses: record, void, list with filters and a total, receipt upload and download, under a
    new **Expenses** section;
  - report exports in CSV, Excel and PDF for the five drill-downs and the expense list, as a job
    (ADR-023), with a "Your exports" page and a download route;
  - the permission matrix rows, property scope, read-only behaviour, support operators, audit,
    tenant isolation, the export registry entries (ADR-024), purge of export files, demo data.
- **Out (explicitly):**
  - departures and the finance report (part 2, below);
  - charts and trends over time (TD130); scheduled or emailed reports; custom report builder;
  - custom expense categories (a fixed list, see Interpretations; TD131), editing an expense
    (void and record again), recurring expenses, vendors as records, expense approvals;
  - expenses in the ledger (Interpretations);
  - deleting expired export files from storage (TD132);
  - Playwright tests (standing rule, PARALLEL.md).

### Part 2 (specified after features 6 and 7 merge; not built here)
The definitions are fixed now, so the coordinator can check features 6 and 7 against them.
- **Departures** (needs feature 7's notices and physical exit):
  - checked-in active stays whose active notice has a computed exit date in
    `[today, today + DASHBOARD_WINDOW_DAYS)`, plus *late* ones (exit date before today, not yet
    exited);
  - a transfer is never a departure;
  - drill-down, export and role rules as for arrivals.
- **Finance report** (`report.finance`; needs feature 6's payments, allocations and postings,
  and feature 7's deductions and refunds). For a date range `[from, to]` (property calendar
  dates) and a property filter:
  - *Accrual view*: income = − Σ entries on `revenue_rent`, `revenue_fees` and
    `revenue_deductions` whose transaction was posted in the range (posting date = the
    transaction's `created_at` as a property date), split by account. A void's reversal reduces
    the income of the period it is posted in.
  - *Cash view*: money received = Σ succeeded payments with `received_at` in the range, minus
    reversals posted in the range, split into rent and fees, deposits, and advance credit by
    what the money was allocated to; refunds paid in the range are shown apart.
  - *Dues* at the end of the range = Σ `receivable` posted up to `to`.
  - *Deposits*: deposits collected in the range, and deposit held at `to` (− Σ
    `deposit_liability`). Deposits are shown in their own block and are never part of income,
    in either view (F11.3).
  - *Expenses*: Σ non-void expenses with `spent_on` in the range, by category.
  - *Net*: income − expenses, per view.
  - Reconciliation AC: every figure equals the sum of the rows of its own drill-down (invoices,
    payments, refunds, expenses), and Σ of every transaction's entries is 0.
  - Property attribution: a ledger transaction's property is its source's (invoice, payment,
    settlement). Feature 6 may instead add `property_id` to `ledger_transactions`; part 2 uses
    whichever exists.

## Behaviour (what, not how)

### Time and scope (every metric and list)
- **As of.** Every metric and list is computed at the request instant `now` (the injected
  clock). *Today* is `propertyDate(now)` in the property's time zone (`DEFAULT_TIME_ZONE`,
  Asia/Kolkata, for every property today). The page shows "As of 10:42" and is never cached
  (ADR-019).
- **One snapshot.** The five metrics of one page view are read in one read-only `withTenant`
  transaction at `REPEATABLE READ`, so they agree with each other.
- **Properties counted.** Active properties in the caller's property scope. Archived properties
  count nowhere.
- **Property filter.** `propertyId` (optional): one property in scope. A property outside the
  scope or of another organisation → `NOT_FOUND`. An archived property in scope → empty
  results, not an error. Any other filter value outside its allow-list → `VALIDATION_FAILED`.

### Metric definitions (F16.1, F16.2)
| Metric | Counts | Shown as | Drill-down rows (default order) |
|---|---|---|---|
| **Occupancy** | Beds with an occupied stay: `kind = stay`, `status = active`, `checked_in_at` set | `occupied` of `physical capacity` and the rate `occupied ÷ physical` to one decimal (0 % when there are no beds) | One row per occupied stay: property, room, bed, resident, check-in date (property, room, bed) |
| **Sellable vacancy** | Sellable beds (condition `ready`, not archived, active property) with no active stay of kind `stay` and no live hold (`hold_expires_at > now`) | a count, with "of N sellable" | One row per vacant bed: property, room, bed, room type, current monthly rate (property, room, bed) |
| **Arrivals** | Expected arrivals: `kind = stay`, `status = active`, `checked_in_at` null, start date `< today + DASHBOARD_WINDOW_DAYS`. A start date before today is *late* and still counts | a count, with "N late" | One row per stay: property, bed, resident, start date, late flag (start date, resident) |
| **Overdue dues** | Invoices of kind `cycle`, `adhoc` or `deposit`, status `issued` or `partially_paid`, `due_date < today`, `amountDue > 0` | Σ amount due (rupees), the number of invoices and of distinct residents | One row per invoice: number, resident, property, due date, days overdue, amount due (days overdue desc, number) |
| **Open tickets** | Tickets with status `open`, `assigned`, `in_progress` or `reopened` | a count, with "N emergency" | One row per ticket: property, title, priority, status, assignee, age in days (priority emergency→low, then oldest) |

Notes on the definitions:
- Occupancy counts stays, not bed conditions: an occupied bed under `maintenance` is still
  occupied. The physical capacity is non-archived beds of active properties (F2.4).
- Sellable vacancy is exactly the board's *Vacant* state and `listVacantBeds` (one definition,
  `liveStayCondition`). An expected arrival and a live hold make a bed not vacant; an expired
  hold does not. Beds under `maintenance`, `cleaning` or `blocked` are never sellable vacancy
  (F16 AC).
- A hold (`kind = hold`) is never an arrival.
- Overdue uses the due date, not the late-fee grace days. The amount due is billing's
  `amountDue` (total + non-void adjustments − allocations). An `adjustment` invoice is never
  listed, a void invoice is never listed, and an invoice due today is not overdue. **Until
  feature 6 merges, allocations are 0 and no invoice is `paid`, so every past-due invoice is
  overdue.** When feature 6 changes `amountDue` and the paid statuses, this metric follows with
  no change here (the status filter keeps the candidate set small).
- Every metric and its drill-down come from the same query, so the count and the list total
  never differ (F16 AC). The export of a drill-down uses that query too (AC13).

### Command centre (Overview page, `/o/[orgSlug]`)
- **Who sees which metric** (each needs `report.operations` plus the read permission of its
  data; doc 03 §3.5 unchanged):

  | Metric | Also needs | owner | admin | warden | accountant | maintenance | support operator |
  |---|---|---|---|---|---|---|---|
  | Occupancy, Sellable vacancy | `property.view` | ● | ● | ● | ● | — | ● |
  | Arrivals | `resident.view` | ● | ● | ● | ● | — | ● |
  | Overdue dues | `ledger.view` | ● | ● | — | ● | — | ● |
  | Open tickets | `ticket.view` | ● | ● | ● | — | — | — |

- A role without `report.operations` (maintenance) keeps today's Overview (welcome banner,
  property list, next steps) with no metric tiles. Residents never reach `/o`.
- Each tile is a link to its drill-down with the current property filter.
- The property filter is a select of the properties in scope ("All properties" first), kept in
  the URL (`?property=`).
- The existing tiles (Properties, Physical beds, Sellable beds) stay.
- In the demo organisation the existing demo banner marks the data as sample data (F16.2).
- Empty states: no properties → today's "Add your first property" step; a metric of 0 shows 0
  with its link (the list says what 0 means).

### Drill-downs (Reports section, `/o/[orgSlug]/reports/...`)
- Pages: `/reports` (index of the five lists and "Your exports"), `/reports/occupancy`,
  `/reports/vacancy`, `/reports/arrivals`, `/reports/overdue`, `/reports/tickets`,
  `/reports/exports`.
- Nav section "Reports" (`report.operations`). Each page checks its metric's permissions with
  `forbidden()` (ADR-022): e.g. a warden on `/reports/overdue` → 403.
- Filters: `property` on every list; `window` on arrivals (1 to 31 days, default
  `DASHBOARD_WINDOW_DAYS`); `priority` on tickets; `minDays` on overdue (0 to 365). 20 per
  page (`PAGE_SIZE`), stable order, page beyond the end → empty page.
- Each list has "Export" (CSV / Excel / PDF) for holders of `report.export`.
- Rows link to their record (bed board, resident, invoice, ticket) only where the viewer holds
  that record's permission.

### Expenses (F11.1; Expenses section, `/o/[orgSlug]/expenses`)
- **Record** (`recordExpense` ✱, `expense.manage`: propertyId, category, vendor, amountPaise,
  spentOn, mode, description?, idempotencyKey):
  - `category` from the fixed list: `utilities`, `repairs`, `salaries`, `food`, `supplies`,
    `rent_and_lease`, `internet_and_phone`, `other` **[added]** (labels in the UI);
  - `vendor` 1–120 characters (trimmed); `description` 0–500 characters;
  - `amountPaise` 1 to 10^12; the form takes rupees and sends paise;
  - `spentOn` a date not after today (property time zone) and not before 2000-01-01;
  - `mode`: `cash`, `bank_transfer`, `upi`, `card`, `other`;
  - the property must be active and in scope (archived → `INVALID_TRANSITION`, outside scope →
    `NOT_FOUND`);
  - a retry with the same idempotency key returns the first expense and writes nothing
    (ADR-008);
  - audit `expense.recorded` (property, amount, category; no vendor or description in the
    audit payload).
- **Void** (`voidExpense`, `expense.manage`: expenseId, reason 1–500):
  - sets `voided_at`, `voided_by`, `void_reason`; nothing else ever changes and nothing is
    deleted (a database trigger allows only the void fields and the set-once
    `receipt_document_id`);
  - voiding a void expense → `INVALID_TRANSITION`;
  - a correction is a void plus a new expense **[added]**;
  - audit `expense.voided`.
- **Receipt** (two steps, like ticket photos, because the file needs its expense as owner):
  - `requestExpenseReceiptUpload` (`expense.manage`: expenseId, fileName, contentType,
    sizeBytes) → a presigned POST and a `documents` row (`owner_type = 'expense'`, kind
    `receipt`, `pending_upload`). JPEG, PNG, WebP or PDF; at most `MAX_UPLOAD_BYTES`.
  - `confirmExpenseReceiptUpload` (documentId) checks the stored object's size and magic
    number, marks it `uploaded`, sets the expense's `receipt_document_id`, and writes audit
    `expense.receipt_attached`. Confirming twice returns the same result.
  - One receipt per expense: a second request when one is attached → `INVALID_TRANSITION`
    ("This expense already has a receipt"). A void expense takes no receipt.
  - Errors: `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `UPLOAD_MISSING`, `UPLOAD_MISMATCH`.
  - Download: `GET /api/expense-receipts/:documentId?org=<slug>` (session +
    `authorize(report.finance)` on the expense's property) → 302 to a 60 s presigned attachment;
    the same 404 for signed out, no `org`, another organisation, outside the scope, a role
    without `report.finance`, a pending upload, an unknown id. `/api/documents/:id` and
    `/api/ticket-photos/:id` never serve an expense receipt, and this route serves nothing else.
- **List** (`report.finance`; owner, accountant; never a support operator, human decision
  2026-12-07):
  - filters: property, category, mode, `from`/`to` (spent-on dates, `from ≤ to`), `voided`
    (`exclude` default, `include`, `only`); 20 per page, `spent_on` desc then id;
  - a total line: count and Σ amount of the filtered non-void rows (a voided row is never in
    the total);
  - each row: date, property, category, vendor, amount, mode, receipt link, void marker;
  - "Record expense" and "Void" only for `expense.manage`;
  - nav section "Expenses" (`report.finance`).
- Expenses are not ledger postings (Interpretations).

### Report exports (F11 AC "export with filters", F16.1)
- **Reports** that can be exported, each with its own permission (on top of `report.export`):

  | `report` | Own permission | Columns |
  |---|---|---|
  | `occupancy` | `report.operations`, `property.view` | property, room, bed, resident, check-in date |
  | `vacancy` | `report.operations`, `property.view` | property, room, bed, room type, monthly rate (₹) |
  | `arrivals` | `report.operations`, `resident.view` | property, bed, resident, start date, late |
  | `overdue` | `report.operations`, `ledger.view` | invoice number, resident, property, due date, days overdue, amount due (₹) |
  | `tickets` | `report.operations`, `ticket.view` | property, title, priority, status, assignee, opened on, age (days) |
  | `expenses` | `report.finance` | date, property, category, vendor, amount (₹), mode, description, receipt (yes/no), voided, void reason |

- **Request** (`requestExport` ✱, `report.export` + the report's own: report, filters, format
  `csv` / `xlsx` / `pdf`, idempotencyKey):
  - filters are the list's allow-listed filters; the property filter must be in scope;
  - the export is pinned to the request instant (`as_of`): its "today" is the request's;
  - the rows are counted in the request: above `EXPORT_MAX_ROWS` → `TOO_MANY_ROWS` (409), and
    a PDF above `EXPORT_PDF_MAX_ROWS` → `TOO_MANY_ROWS` with "Use CSV or Excel for this many
    rows." Nothing is stored either way;
  - otherwise it writes a `report_exports` row (`queued`) and one `report.export` job (dedup
    `report_export:<id>`) in one transaction with audit `report_export.requested` (report,
    format, filters, row count), then kicks the job after commit;
  - a retry with the same key returns the first export (ADR-008);
  - allowed in a read-only organisation (exports are reads, F17.3, doc 03 §3.6); a support
    operator → `FORBIDDEN` (no exports in a support context, as for `org.export`).
- **The job** (`report.export`):
  - loads the export, re-checks that the requester is still an active member whose role and
    scope allow the report and its property filter (else `failed` / `forbidden`, nothing
    stored);
  - reads the rows with the drill-down's query at `as_of`, in keyset pages, and streams the
    file to private storage (`writeObject`, key `org/<orgId>/<uuid>`);
  - marks it `ready` with `row_count`, `size_bytes` and `ready_at`, or `failed` with a reason
    code (`forbidden`, `timeout`, `storage`, `internal`) and no object left behind;
  - one attempt must finish within `JOB_BATCH_SECONDS`; a failure is retried by the job runner
    up to `JOB_MAX_ATTEMPTS`.
- **Formats** (ADR-016):
  - *CSV*: UTF-8 with BOM, RFC 4180, a header row, formula-leading cells escaped (`src/lib/csv`);
  - *Excel*: one sheet named after the report, a bold frozen header row, dates as dates, money
    as numbers with two decimals, formula-leading text escaped the same way;
  - *PDF*: A4 landscape, the report's title, the organisation's name, the filters in words,
    "As of <date time>", the table, and "N rows" at the end;
  - money is shown in rupees with two decimals, converted from paise by integer arithmetic;
  - the file name is `<report>-<yyyy-mm-dd>.<ext>`.
- **Download** (`GET /api/exports/:exportId?org=<slug>`, session + `authorize()` on the report's
  permissions):
  - only the member who requested it; they must still hold the report's permissions and scope;
  - `ready` and `ready_at` within `EXPORT_KEEP_DAYS` → 302 to a 60 s presigned attachment
    (nosniff) and audit `report_export.downloaded`;
  - `queued` or `running` → 202 `{"status":"pending"}`;
  - everything else → the same 404 body: signed out, no `org`, another organisation, another
    member's export, permission or scope lost, `failed`, expired, unknown id.
- **Your exports** (`/reports/exports`, `report.export`): the member's own exports, newest first,
  20 per page: report, format, filters in words, status, rows, requested at, "Download" while it
  can be downloaded. It refreshes while any is `queued` or `running` (a client poll that calls a
  kick action, like the billing run page). The export dialog appears only on lists the member
  can see.

### Permissions (doc 03 §3.5: no new permission, no matrix change)
| Permission | Who (●) | Here |
|---|---|---|
| `report.operations` | owner, admin, warden, accountant | The command centre, the Reports section and its lists (with each metric's own read permission) |
| `report.finance` | owner, accountant | The expense list, receipts, the expense export |
| `expense.manage` | owner, accountant | Record, void, receipt upload |
| `report.export` | owner, admin, warden, accountant | `requestExport`, Your exports, download (with the report's own permissions) |
| `ledger.view` / `ticket.view` / `resident.view` / `property.view` | as today | The per-metric checks above |

- Warden's "ops only" `report.export` is enforced by the report's own permission (`overdue`
  needs `ledger.view`, `expenses` needs `report.finance`).
- Maintenance and residents: every Reports and Expenses page → 403 (`forbidden()`), every action
  → `FORBIDDEN`, and the nav sections are hidden.
- `expense.manage` is a write: a read-only organisation gets `ORG_READ_ONLY` on record, void and
  both receipt actions. Reports, lists, receipt download and exports keep working.
- A support operator with an active grant sees the metrics their view permissions allow
  (`report.operations`, `ledger.view`, …), never tickets, never exports, never an expense write
  and **never expenses or any finance report** (human decision 2026-12-07): the Expenses pages
  stay a 403 for a support context (`authorize()` is unchanged: a support context acts as an
  admin, whose matrix row has no `report.finance`) and the Expenses nav link is hidden there.

### Audit (one row per write, in its transaction)
New `AUDIT_ACTIONS`: `expense.recorded`, `expense.voided`, `expense.receipt_attached`,
`report_export.requested`, `report_export.downloaded`. The job's status changes are not audited
(only the request and each download). Payloads hold ids, amounts, codes and filters, never vendor
names, descriptions or file names.

### Errors (deltas against doc 03 §3.3/§3.6)
- **Changed:** `recordExpense` takes `category` (fixed list), `mode`, `description?` and
  `idempotencyKey` instead of `categoryId` and `receiptDocumentId` (the receipt is attached
  after).
- **New actions:** `voidExpense`, `requestExpenseReceiptUpload`, `confirmExpenseReceiptUpload`,
  `continueReportExports` (the kick from Your exports, `report.export`).
- **`requestExport`:** gains `idempotencyKey`; `TOO_MANY_ROWS` also for a PDF above
  `EXPORT_PDF_MAX_ROWS`; a support context → `FORBIDDEN`.
- **New route:** `GET /api/expense-receipts/:documentId?org=`. **Changed route:**
  `GET /api/exports/:exportId` gains `?org=<slug>` (a person may belong to several
  organisations, as for documents).
- **Reused codes:** `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`,
  `INVALID_TRANSITION`, `TOO_MANY_ROWS`, `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`,
  `UPLOAD_MISSING`, `UPLOAD_MISMATCH`. No new code.

### Data (doc 04 deltas, written in ticket 05)
- `expenses`: org_id, property_id (composite FK to properties), category, vendor, description,
  amount_paise (1 to 10^12), spent_on (date), mode, receipt_document_id (composite FK to
  documents, set once), recorded_by, created_at, voided_at, voided_by, void_reason,
  idempotency_key. `UNIQUE(org_id, idempotency_key)`; index `(org_id, property_id, spent_on
  DESC, id)`; checks on category, mode, amount, void fields all-or-none. Trigger: no DELETE; an
  UPDATE may only set the void fields once and `receipt_document_id` once. RLS enabled and
  forced. Doc 04's `expense_categories` table is not built (Interpretations).
- `report_exports`: org_id, requested_by, report, format, filters jsonb (allow-listed values and
  ids only), as_of, status (`queued`/`running`/`ready`/`failed`), failure_reason (code), row_count,
  size_bytes, storage_key, job_id, idempotency_key, created_at, ready_at.
  `UNIQUE(org_id, idempotency_key)`; index `(org_id, requested_by, created_at DESC, id)`. RLS
  enabled and forced.
- `documents.owner_type` gains `expense` (a new migration replaces the check).
- Export registry (ADR-024): `expenses` is exported (`vendor`, `description` personal; purge
  anonymises `vendor` to `Removed` and `description` to null; amounts stay). `report_exports`
  goes in `EXPORT_EXCLUDED` ("generated files about the organisation's records, not records").
  Purge also deletes every `report_exports.storage_key`.

## Acceptance criteria
- AC1: (F16.1 occupancy, unit on real Postgres) With a fixed clock, two active properties and
  one archived one, the occupancy metric counts exactly the checked-in active stays of active
  properties in scope: not holds, expected arrivals, ended, cancelled or expired stays, nor any
  stay of the archived property. An occupied bed under `maintenance` counts. Physical capacity
  excludes archived beds; the rate is `occupied ÷ physical` to one decimal, and 0 % with no beds.
- AC2: (F16 AC "maintenance beds excluded from sellable vacancy", F2.4) Sellable vacancy counts
  `ready`, non-archived beds of active properties with no active stay and no live hold. Beds under
  `maintenance`, `cleaning` and `blocked` are excluded; a bed with a live hold or an expected
  arrival is excluded; a bed whose hold expired (by the clock, before any write marks it) is
  counted. For each property it equals `boardFor(...).summary.byState.vacant` and
  `listVacantBeds(...).length`.
- AC3: (F16.1 arrivals) With `DASHBOARD_WINDOW_DAYS = 7` and today = 10 Jan (property time
  zone), expected arrivals starting 8 Jan (late), 10 Jan and 16 Jan count, 17 Jan does not; a
  checked-in stay, a hold and a cancelled stay never count; the late count is 1. `window=1`
  counts only 8 and 10 Jan; `window=0` or `32` → `VALIDATION_FAILED`.
- AC4: (F16.1 overdue dues) With today = 10 Jan: a cycle invoice due 9 Jan counts, one due
  10 Jan does not; a void invoice and an `adjustment` invoice never appear; a cycle invoice
  with a −500 adjustment shows its amount due reduced by 500, and one adjusted to 0 is not
  overdue; a deposit and an ad-hoc invoice past due count. The amount equals Σ `amountDue` of
  the listed invoices, the resident count is distinct residents, and `minDays=2` keeps only
  invoices due on or before 8 Jan.
- AC5: (F16.1 open tickets) Tickets in `open`, `assigned`, `in_progress` and `reopened` count;
  `resolved` and `closed` do not; the emergency count is the open ones with priority
  `emergency`; `priority=high` filters the list and the count alike.
- AC6: (F16 AC "dashboard counts match detail lists", F16.2) For every metric, with and without
  a property filter, the command centre's number equals the drill-down's total and the number
  of rows read through every page (20 per page, stable order, no row twice, none missed);
  the five metrics of one page view come from one snapshot.
- AC7: (scope, filters) A warden scoped to P1 sees only P1's numbers and rows; `property=P2`
  (out of scope) and another organisation's property id → `NOT_FOUND`; an archived property in
  scope → zeros and empty lists; an unknown filter or value → `VALIDATION_FAILED`.
- AC8: (roles, F16.2 "role scoped") The command centre data returned for each role holds exactly
  the metrics of the visibility table: owner and admin all five, warden no overdue dues,
  accountant no open tickets, a support operator with a grant no open tickets; maintenance gets
  no metrics and its Overview is unchanged. Every `/reports/*` and `/expenses` page carries a
  `forbidden()` guard with the right permissions (source scan, as billing-07), and the nav shows
  "Reports" and "Expenses" only to the roles that hold their permission.
- AC9: (F11.1 record, ADR-008, audit) An accountant records an expense: the row has every
  field, `recorded_by` and the property; one `expense.recorded` audit row with no vendor or
  description in its payload. The same idempotency key again returns the same expense and
  writes no second row or audit. Validation: amount 0 or above 10^12, a future `spentOn`, an
  unknown category or mode, an empty or 121-character vendor → `VALIDATION_FAILED` with the
  field named; an archived property → `INVALID_TRANSITION`; a property outside the scope →
  `NOT_FOUND`.
- AC10: (F11.1 void, immutability) `voidExpense` sets the void fields and writes
  `expense.voided`; voiding again → `INVALID_TRANSITION`. As `app_rw`, a `DELETE` of an expense,
  an `UPDATE` of its amount, vendor, description or date, a second change of the void fields or
  of `receipt_document_id` all fail in the database. Vendor and description never change, except
  that purge (and only purge, flagged by `app.purging`) anonymises them (human decision
  2026-12-07): the same `Removed` / NULL written by an ordinary tenant session is refused.
- AC11: (F11.1 receipt, ADR-011) Request + upload + confirm attaches a JPEG, PNG, WebP or PDF
  receipt and writes `expense.receipt_attached` once (a second confirm returns the same result
  with no new audit). A GIF → `FILE_TYPE_NOT_ALLOWED`; above `MAX_UPLOAD_BYTES` →
  `FILE_TOO_LARGE`; a PNG declared as PDF → `UPLOAD_MISMATCH`; no object → `UPLOAD_MISSING`; a
  second receipt or a void expense → `INVALID_TRANSITION`. The receipt route returns 302 to a
  60 s attachment for owner and accountant in scope, and the same 404 body for the other cases
  listed in Behaviour; `/api/documents/:id` and `/api/ticket-photos/:id` return 404 for a
  receipt.
- AC12: (F11 AC "reports reconcile", list) The expense list filters by property, category,
  mode, date range and voided; `from > to` → `VALIDATION_FAILED`; the total equals Σ
  `amount_paise` of the filtered non-void rows (a voided row is listed with `voided=include` but
  never in the total); a scoped accountant sees only their properties' expenses.
- AC13: (F16 AC "counts match exports", F11 AC "export with filters") For each of the six
  reports and each format, `requestExport` followed by the job produces a file whose data rows
  equal the drill-down's rows for the same filters and instant (same count, same order, same
  values): CSV parsed back, Excel read back with `exceljs`, and the PDF's text holding the title,
  the filters and "N rows". A cell `=HYPERLINK(...)` in a vendor or ticket title is written
  escaped in CSV and Excel. Amounts in paise 123456 appear as 1234.56.
- AC14: (requestExport rules) A warden asking for `overdue` or `expenses` → `FORBIDDEN`; an
  admin asking for `expenses` → `FORBIDDEN`; maintenance → `FORBIDDEN`; a property filter out
  of scope → `NOT_FOUND`; rows above `EXPORT_MAX_ROWS` (set low in the test) → `TOO_MANY_ROWS`
  and a PDF above `EXPORT_PDF_MAX_ROWS` → `TOO_MANY_ROWS`, with no row, job or audit written; the
  same idempotency key twice → one export, one job, one audit row; a rolled-back request leaves
  no job. A requester whose role changes to maintenance before the job runs → the export ends
  `failed` with `forbidden` and nothing is stored.
- AC15: (download route) `GET /api/exports/:id?org=` → 302 to a 60 s attachment for the
  requester of a `ready` export within `EXPORT_KEEP_DAYS` (one `report_export.downloaded` audit
  row per download); 202 `{"status":"pending"}` while `queued` or `running`; the same 404 body for
  signed out, no `org`, another organisation, another member of the same organisation, a lost
  permission, `failed`, expired (fake clock) and an unknown id.
- AC16: (read-only, support) In a `read_only` organisation: the command centre, every list, the
  receipt download, `requestExport`, the job and the download all work; `recordExpense`,
  `voidExpense` and both receipt actions → `ORG_READ_ONLY` with nothing written. A support
  operator with an active grant sees the permitted metrics and lists, gets `FORBIDDEN` on
  `requestExport`, on the expense list and on every expense write, and the Expenses link is not
  in their navigation (human decision 2026-12-07).
- AC17: (invariants 5, 6; isolation, audit, ADR-024)
  - every new action with another organisation's ids → `NOT_FOUND` and nothing changes; the
    cross-tenant sweep (`SERVER_ACTIONS`, `AUDIT_CASES`) lists every new action and audit case;
  - `expenses` and `report_exports` have RLS enabled and forced, and B's `withTenant` can't
    read, insert for or update A's rows;
  - each write writes exactly one complete audit row;
  - the export registry catalogue test passes with `expenses` exported and `report_exports`
    excluded; purging an organisation deletes its report export files and anonymises expense
    vendors and descriptions.
- AC18: (demo, ADR-017) After `pnpm db:seed-demo`, the demo organisation has about ten expenses
  across categories over the last two months (one with a stored receipt, one void), and its
  command centre shows non-zero occupancy, vacancy, arrivals, overdue dues and open tickets.
  Seeding twice changes nothing.

- AC19: (F16.1 departures, unit on real Postgres) With a fixed clock, `DASHBOARD_WINDOW_DAYS = 7`
  and today = 10 Jan: a checked-in active `stay` whose active notice has a computed exit date
  of 10 Jan, 16 Jan or 3 Jan (late) counts; 17 Jan, a withdrawn or completed notice, a stay with
  no notice, a stay not checked in, an ended stay and a stay of an archived property do not; a hold
  and a stay ended by a transfer never count. The tile shows the count and "N late". The
  drill-down lists exactly that many rows (property, bed, resident, exit date, late flag; exit
  date, resident) with and without a property filter.
- AC20: (departures roles, export) Departures follow arrivals' rules: `report.operations` +
  `resident.view` (a warden scoped to P1 sees only P1; a maintenance role sees no departures tile);
  the Reports page `/reports/departures` and the export (`departures` in the catalogue, CSV,
  Excel, PDF) hold exactly the drill-down's rows.
- AC21: (F11 finance report, accrual, cash, expenses; F11.3) For a range and property filter,
  with fixed postings: *accrual income* is − Σ entries on `revenue_rent`, `revenue_fees`,
  `revenue_deductions` of transactions posted in the range (property date), split by account,
  a void's reversal reducing the period it is posted in; transactions of type `opening_balance`
  and every deposit posting are never income. *Cash received* is Σ succeeded (and later
  reversed) payments received in the range minus reversals posted in the range, split into
  rent and fees, deposits and advance credit by allocation; refunds paid in the range
  (ledger type `refund`) are shown apart. *Expenses* are Σ non-void expenses in the range by
  category plus the range's provider fees (`provider_fees` account), shown as their own line.
  *Net* per view is income minus expenses (cash income is the rent and fees line).
- AC22: (reconciliation, invariant 2) *Dues* at `to` = Σ `receivable` posted up to the end of
  `to`; *deposit held* at `to` = − Σ `deposit_liability` up to then; *deposits collected* is the
  cash view's deposits line. Every figure equals the sum of its own drill-down's rows (income
  rows, payment rows, refund rows, provider fee rows, balance rows, expenses) and Σ of every
  transaction's entries is 0.
- AC23: (finance rules) `report.finance` is needed (a warden or maintenance role →
  `FORBIDDEN`); property scope limits every figure; a property outside the scope or of another
  organisation → `NOT_FOUND`; `from > to`, a missing date or a range over 366 days →
  `VALIDATION_FAILED`; a range with no postings gives zeros; the property attribution of a
  ledger transaction is its source's (invoice, payment, matched provider settlement), else the
  resident's latest stay's property; works in a `read_only` organisation.
- AC24: (finance export, F11 AC "export with filters") `finance` is in the export catalogue: the
  file (CSV, Excel, PDF) holds one row per figure (section, line, amount) equal to the report
  page's figures for the same filters and instant; requested only with `report.finance` +
  `report.export`; support context → `FORBIDDEN`.

## Edge cases and failure modes
- **Double click / retry:** `recordExpense` and `requestExport` carry idempotency keys; void
  twice → `INVALID_TRANSITION`; confirm twice returns the first result; the export job is
  deduplicated by its key and a retried attempt rewrites the object under the same key before
  marking `ready`.
- **Data changing between request and job:** the export reads at `as_of` for its date rules,
  but rows are current: a bed checked in after the request can differ. The tests write nothing
  in between; the PDF prints "As of" the request instant.
- **Concurrent first downloads:** a download only presigns; nothing is rendered there.
- **Job crash mid-file:** the writer is aborted (or the lease expires), the object never
  appears, and the next attempt starts again from the first row.
- **Huge organisation:** 20,000 beds and 17,000 residents: each metric is one aggregate query on
  existing indexes (`beds(org_id, property_id, condition)`, stays by bed, invoices by property
  and due date, tickets by property and status); a 250,000-row Excel export streams within the
  job budget (bounded memory). An export that times out fails with `timeout` and the page says
  "Try a narrower filter".
- **No properties / no data:** every metric 0, every list an empty state, an export of 0 rows is
  allowed (a header only).
- **Time zone boundaries:** an invoice due "yesterday" at 00:30 IST on the server's UTC date is
  still overdue by the property date (fake clock test inside AC4).
- **Another organisation's or property's ids:** `NOT_FOUND`, never `FORBIDDEN`.
- **Stale scope:** a member whose scope shrinks after requesting an export can't download a file
  that includes a property no longer in scope (404).
- **Formula injection:** vendor, description, resident names and ticket titles are escaped in
  CSV and Excel.

## Non-functional
- **Speed** (N1): the command centre p95 under 2 s on the pilot workload, as at most five
  aggregate queries plus the property list in one transaction; each drill-down page is one
  query plus a count. An export of 10,000 rows completes in one job attempt in under 10 s
  locally.
- **Limits** (env, `src/server/env.ts`, validated, in the README config table and doc 09 §9.5):

  | Key | Default | Meaning |
  |---|---|---|
  | `DASHBOARD_WINDOW_DAYS` | `7` (1–31) | Days ahead the arrivals metric (and part 2's departures) looks, today included **[added]** |
  | `EXPORT_MAX_ROWS` | `250000` | Most rows in one report export (doc 02 §2.9; already in doc 09 §9.5) |
  | `EXPORT_PDF_MAX_ROWS` | `2000` (1–10,000) | Most rows in a PDF export; above it, CSV or Excel **[added]** |
  | `EXPORT_KEEP_DAYS` | `7` (1–30) | Days a ready report export can be downloaded **[added]** |

  Reused: `PAGE_SIZE`, `MAX_UPLOAD_BYTES`, `JOB_BATCH_SECONDS`, `JOB_KICK_SECONDS`,
  `JOB_MAX_ATTEMPTS`.
- **Accessibility:** tiles are links with their full meaning as text ("12 of 40 beds occupied,
  30 %"), not colour; 320 px, keyboard, labelled filters, the export dialog's submit disabled
  while pending, status changes announced politely.
- **Logs:** export outcomes log export id, report, format, row count, duration and failure code;
  never filters' resident names, vendors or file names.
- **Dependencies:** `exceljs` (ADR-016 already accepted it; not installed yet; pinned exact,
  MIT). PDF reuses `@react-pdf/renderer`. CSV reuses `src/lib/csv`. Nothing else.

## Interpretations (open questions resolved here)
| Question | Decision | Based on |
|---|---|---|
| Where is the dashboard? | On the Overview page, which every staff member lands on; the drill-downs live in a new Reports section (A130) | PRD FR-16 "too many screens"; PRD §11 shell (overview, …, reports) |
| Occupancy: of what? | Occupied stays ÷ physical capacity; condition doesn't matter for occupied beds | GLOSSARY "Occupancy", "Physical capacity"; doc 04 §4.2.2 |
| Is an expected arrival or hold vacant? | No; a live hold or any active stay makes a bed not vacant; an expired hold is vacant | GLOSSARY "Sellable vacancy", "Hold"; `liveStayCondition` |
| Arrivals window | Today + 6 days by default (`DASHBOARD_WINDOW_DAYS`), late arrivals included (A131) | PRD role table "Arrivals" for admins; a late arrival needs action |
| Overdue: due date or after grace? | After the due date; grace only delays the late fee (A132) | GLOSSARY "Dues"; billing A86 |
| Overdue before payments exist | Uses `amountDue`; every unpaid past-due invoice is overdue until feature 6 records payments, then the same code is right | billing spec "Seams: amountDue (feature 6)" |
| Who sees money and tickets on the dashboard? | Each metric needs its data's read permission besides `report.operations` (A133) | PRD §7 (warden "no unrestricted finance"); doc 03 F14 note; the matrix rows as they are |
| Expense categories: table or list? | A fixed list of eight in code (check constraint); doc 04's `expense_categories` is not built; custom categories later (TD131) (A134) | PRD "Record expense category"; reports group cleanly; no settings screen needed |
| Can an expense be edited? | No: void with a reason and record again; one receipt, set once (A135) | F11 "important changes are auditable"; ADR-006 append-only spirit |
| Do expenses post to the ledger? | No. The ledger is per-resident receivables and deposits (ADR-006 accounts); expenses are their own append-only table, and part 2 reads both | ADR-006 account list; doc 04 §4.2.8 |
| Exports in the request or as a job? | As a job (ADR-023), one attempt per file, with a kick after the request (A136) | doc 02 §2.9 "every export is generated as a job into S3" |
| Who can download an export? | Only the member who asked, while they still may see it, for `EXPORT_KEEP_DAYS` (A136) | N6 data minimisation; doc 03 route row |
| Support operators and exports | Views yes, exports no | `SUPPORT_VIEW_PERMISSIONS` comment "never exports" |
| PDF of 250,000 rows? | No: PDFs up to `EXPORT_PDF_MAX_ROWS` (2,000); CSV and Excel up to `EXPORT_MAX_ROWS` (A137) | React-PDF renders in memory; a 2,000-row PDF is ~60 pages |
| Departures and the finance report now? | Part 2, after features 6 and 7; their definitions are fixed above | Notices, exits, payments and refunds don't exist yet |

**Register** (doc 01 §1.6, ticket 05 writes them; ids proposed, the coordinator may renumber):
- **A130**: the command centre on Overview, drill-downs in Reports.
- **A131**: the arrivals window and late arrivals.
- **A132**: overdue by due date.
- **A133**: per-metric permissions.
- **A134**: fixed expense categories, expense modes.
- **A135**: expenses are voided, never edited; one receipt.
- **A136**: report exports as jobs, requester-only download, keep days.
- **A137**: the PDF row cap.

## Decisions
### Decisions taken (coordinator to confirm)
1. **Split into part 1 and part 2.** Part 1 is buildable now; departures and the finance report
   wait for features 6 and 7. *Reason:* both need tables that are still being specified; their
   definitions are fixed above so nothing is rebuilt.
2. **Command centre on the Overview page.** *Reason:* it is where everyone lands; a separate
   dashboard page is one more screen (FR-16's problem).
3. **Per-metric permissions** (`report.operations` + the data's read permission). *Reason:*
   keeps warden away from money and accountant away from ticket text with no matrix change.
4. **Overdue reads `amountDue`, filtered to `issued`/`partially_paid`.** *Reason:* feature 6
   changes one function and the statuses; this feature then needs no change.
5. **Fixed expense categories, no `expense_categories` table.** *Reason:* no settings screen,
   stable report grouping; custom categories are TD131.
6. **Expenses outside the ledger.** *Reason:* ADR-006's accounts are resident-level; a general
   ledger is beyond Phase 1.
7. **Expenses are voided, never edited; one receipt each.** *Reason:* auditable, simple,
   mirrors invoices.
8. **Exports run as jobs on the existing runner, one attempt per file.** *Reason:* doc 02
   §2.9; the runner exists (ADR-023); resumable mid-file writing isn't worth it at pilot sizes.
9. **Only the requester downloads; files expire after `EXPORT_KEEP_DAYS` (7).** *Reason:* data
   minimisation (N6); deleting expired objects is TD132.
10. **PDF capped at 2,000 rows.** *Reason:* React-PDF renders in memory inside a 60 s function.
11. **No support-context exports.** *Reason:* `SUPPORT_VIEW_PERMISSIONS` excludes exports.
12. **Dependency:** `exceljs`, pinned exact. **No new ADR**: ADR-016 already accepts it (and
    `@react-pdf/renderer`, already installed). If the coordinator prefers to record the install
    and the streaming-writer choice, it is "ADR-0XX (proposed): ExcelJS streaming writer for
    report exports" — not needed in my view.
13. **Ids proposed:** register A130–A137, debt TD130–TD139 / KD130–KD139; migrations take the
    next free numbers when built (features 6 and 7 are numbering in parallel).
