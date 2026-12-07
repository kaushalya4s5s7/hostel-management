---
type: ticket
id: billing-02
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: [billing-01]
acs: [AC4, AC5, AC6, AC8, AC12]
---

# 02 Run a monthly cycle and see the invoices (F7.1, F7.3, F7.4; tracer)

The thinnest money path end to end: an accountant starts the January run for a property, the
job issues one cycle invoice per checked-in resident (rent, proration, deposit invoice) with
balanced ledger postings, and the invoices appear in the Billing section.

## Steps
- **Pure math** (`src/lib/billing/`, no imports from server):
  - `dates.ts`: integer calendar math on `YYYY-MM-DD`: add months, days between, compare;
  - `periods.ts`: `periodContaining(date, {cycle, billingDay, cycleStartMonth})` → `[start,
    end)`; `splitByPeriods(from, to, …)`; `isBillingDay`;
  - `proration.ts`: `roundHalfUp(a, d, D)` in `BigInt`, `periodRent(rate, cycle)`,
    `lineFor(piece)` → `rent` or `proration`.
  - Unit tests `src/lib/billing/*.test.ts` (AC4, AC5), including the spec's examples and a
    seeded property test.
- **Schema** (migrations **0033** generated `billing_core`, **0034** custom
  `billing_core_constraints`). Every tenant table has `org_id` and composite foreign keys to
  its property/resident/stay like `stays`.
  - Tables:
    - `billing_settings(property_id PK, org_id, cycle_start_month 1–12 default 1, updated_by,
      updated_at)`;
    - `cycle_runs(id, org_id, property_id, period_start, status queued|running|completed|failed,
      pass, cursor_resident_id, residents_examined, invoices_issued, credits_issued,
      total_paise, last_error, started_by, started_role, job_id, created_at, finished_at;
      UNIQUE(property_id, period_start))`;
    - `invoice_sequences(org_id PK, next_number)`;
    - `invoices`:
      - columns: id, org_id, property_id, resident_id, stay_id?, number, kind
        cycle|adhoc|deposit|adjustment, period_start?, issue_date, due_date, status
        issued|partially_paid|paid|void, total_paise, snapshot jsonb, late_fee_paise,
        late_fee_from date?, adjusts_invoice_id?, adjustment_reason manual|stay_credit|late_fee?,
        cycle_run_id?, created_by?, created_role?, voided_at/by/reason, pdf_stored_at,
        void_pdf_stored_at, idempotency_key?;
      - `UNIQUE(org_id, number)`;
      - `UNIQUE(org_id, property_id, resident_id, period_start) WHERE kind = 'cycle' AND
        status <> 'void'`;
      - `UNIQUE(stay_id) WHERE kind = 'deposit' AND status <> 'void'`;
      - `UNIQUE(org_id, idempotency_key)`;
      - check: total ≥ 0 unless `kind = 'adjustment'`; kind adjustment ⇔ adjusts_invoice_id
        set;
      - indexes per the spec;
    - `invoice_lines(id, org_id, invoice_id, kind
      rent|proration|deposit|fee|extra|discount|concession|late_fee|adjustment, description,
      amount_paise (signed), stay_id?, stay_charge_id?, period_from?, period_to?, capped bool,
      position)`;
    - `ledger_transactions(id, org_id, resident_id?, type, source_type, source_id,
      reverses_transaction_id UNIQUE, memo, created_by, created_at)` and
      `ledger_entries(id, org_id, transaction_id, resident_id?, account
      receivable|deposit_liability|revenue_rent|revenue_fees|revenue_deductions|cash_clearing|provider_fees,
      amount_paise)`. The full account list is from ADR-006, so feature 6 needs no change.
  - Custom SQL (0034):
    - RLS forced on all of them;
    - the invoice immutability trigger: only `status → void` with the void fields, feature 6's
      paid statuses, and `pdf_stored_at` / `void_pdf_stored_at` null → value may change; no
      DELETE;
    - `invoice_lines` and both ledger tables: no UPDATE/DELETE/TRUNCATE for `app_rw` (revoke +
      trigger, like `ticket_events`);
    - deferred constraint triggers: Σ lines = invoice total; Σ entries per transaction = 0.
- **Module `src/server/ledger/`:** `postTransaction(tx, {orgId, residentId, type, source,
  entries[]})`, `reverseTransaction(tx, id)`, and `invoicePosting(lines)` (the account mapping
  from the spec). App code imports only `index.ts`.
- **Module `src/server/billing/`:**
  - `common.ts`: `loadInvoice` / `loadRun` (authorize + scope + `NOT_FOUND`), lock helpers in
    the spec's lock order;
  - `numbers.ts`: `nextInvoiceNumber(tx, orgId)` → `INV-000001` (upsert + `UPDATE …
    RETURNING`);
  - `coverage.ts`: one grouped query per chunk;
  - `engine.ts`: `billResident(tx, {property, residentId, periodStart, actor, clock})` →
    cycle invoice + deposit invoice, snapshot (including the late-fee policy and
    `late_fee_from`), posting, audit `invoice.issued`. The late-fee job is enqueued from
    ticket 05, together with its handler: an unregistered type would end `dead`;
  - `runs.ts`: `startCycleRun` (first pass only here; validation of AC10 comes in ticket 03),
    and the job handler `billing.cycle_run` (chunk loop, cursor, progress, `completed`);
  - `balance.ts`: `amountDue` = total (adjustments and allocations come later);
  - `queries.ts`: `listInvoices`, `getInvoice`, `listRuns`, `getRun`.
- **Actions** `src/app/o/[orgSlug]/billing/actions.ts`: `startCycleRunAction` (getCtx →
  service → `kickJobs`), `continueCycleRunAction`.
- **Pages** (design system):
  - `/o/[orgSlug]/billing` (runs per property + "Start run" with a period select, invoice list);
  - `/billing/runs/[runId]` (progress, polling `continueCycleRunAction` while running);
  - `/billing/invoices/[invoiceId]` (header, lines, total, amount due);
  - nav section "Billing" (`ledger.view`, appended).
- **Errors/audit** (append): `cycle_run.started`, `invoice.issued`.
- **Tests:**
  - `tests/db/billing-run.test.ts` (AC6), fake clock;
  - `tests/db/billing-concurrency.test.ts` (AC8): five parallel chunk executions and five
    parallel `billResident` calls on separate connections; the direct duplicate insert as
    `app_rw`;
  - `tests/db/billing-immutability.test.ts` (AC12);
  - a shared `tests/support/billing.ts` (fixture builder: property, beds, residents, checked-in
    stays at given dates; `assertBillingInvariants(orgId)`);
  - append `startCycleRunAction` and `continueCycleRunAction` to `SERVER_ACTIONS`, and the two
    audit cases to `AUDIT_CASES`.

## Notes
- **Shared files touched** (appends): `schema.ts`, `drizzle/` 0033–0034, `errors.ts` (none yet
  unless needed), `audit/actions.ts`, `nav-items.ts`, `tests/db/isolation-and-audit.test.ts`,
  `tests/db/migrations.test.ts`, `src/server/jobs/handlers.ts`.
- The invoice row carries every column tickets 03–06 need (adjustment, void and PDF fields), so
  the immutability trigger is written once. `invoice_corrections` comes in ticket 05.
- **Ledger:**
  - a cycle invoice and its deposit invoice are two ledger transactions;
  - a stay with rate 0 and no charges gets no invoice;
  - the deposit is a separate invoice with `deposit_liability`, never revenue (F11.3).
- **Snapshot:** mask the phone to its last 4 digits; never store the ID number (N6).
- Read `node_modules/next/dist/docs/` before writing pages or the polling client component.
