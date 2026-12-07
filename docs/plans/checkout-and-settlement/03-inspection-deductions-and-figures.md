---
type: ticket
id: checkout-and-settlement-03
feature: checkout-and-settlement
status: ready-for-agent
spec: docs/specs/checkout-and-settlement.md
depends_on: [checkout-and-settlement-01]
acs: [AC4, AC8, AC9, AC10]
---

# 03 Inspect the room, itemise deductions with evidence, see the live figures (F10.2)

A warden records the inspection and itemised deductions on a draft settlement, attaches
evidence, and sees deposit held, dues, dues offset, credit due and the refundable balance
computed from the ledger. Nothing is posted yet.

**Hard dependency:** feature 6 (`payments-and-ledger`) merged into `integration`. The figures
read dues and deposit held from the ledger, and the tests pay invoices with feature 6's
`recordOfflinePayment`.

## Steps
- **Pure math** `src/lib/settlement.ts`: `settlementFigures({ depositHeld, dues, deductions })`
  → `{ H, D, Q, O, C, R, U }`; `shortfallSuggestion(monthlyRate, exitDate, computedExitDate,
  period)` using billing's `roundHalfUp`; the limits (20 deductions, 30 checklist items, 20
  evidence files) as constants. Unit tests with the spec's examples and a seeded property
  test (AC10: R ≥ 0, O ≤ max(D, 0), O ≤ H − Q, H − Q − O + C = R).
- **Balances:** use feature 6's resident balance read if it exists; otherwise add
  `residentBalances(tx, residentId)` → `{ duesPaise, depositHeldPaise }` in
  `src/server/ledger/balances.ts` (two sums on `ledger_entries(org_id, resident_id, account)`)
  and export it from `ledger/index.ts`.
- **Schema** (one generated, one custom `checkout_settlements_constraints`):
  - `settlements` as spec "Data" (statuses, inspection columns, submitted/dispute/return
    fields, figure columns null until approval); `UNIQUE(stay_id) WHERE status <> 'cancelled'`;
    index `(org_id, property_id, status, created_at DESC, id)`;
  - `settlement_deductions(id, org_id, settlement_id, category, description, amount_paise,
    evidence_document_id?, position)`; `CHECK(amount_paise > 0)`; trigger: insert/delete only
    while the parent is `draft`, `returned` or `disputed`, never UPDATE;
  - settlements trigger: forward-only status changes and set-once figures and approval fields
    (the figures are written in ticket 04, but the trigger lands here);
  - `documents.owner_type` check gains `settlement` (custom migration replacing the check);
  - RLS forced on both tables; `migrations.test.ts`.
- **Service** `src/server/settlement/prepare.ts`: `prepareSettlement` (create or replace the
  draft; `DEDUCTIONS_EXCEED_DEPOSIT`; `disputeResponse` rule for ticket 04's `disputed` state);
  audit `settlement.prepared`. `withdrawNotice` now cancels a draft or returned settlement and
  refuses a submitted one (AC4's remaining part).
- **Evidence** `src/server/settlement/evidence.ts`: request/confirm upload following
  `src/server/maintenance` photo flow (types JPEG/PNG/WebP/PDF, `MAX_UPLOAD_BYTES`, magic
  numbers, `TOO_MANY_FILES` at 20), audit `settlement.evidence_added`; route
  `src/app/api/settlement-evidence/[documentId]/route.ts` (one 404 for every refusal, a support
  context included).
- **Reads:** `settlementForStay` with live figures; the stay checkout page shows the
  inspection form, the deductions editor with the shortfall suggestion, uploads and figures.
- **Export:** `settlements` and `settlement_deductions` entries (purge `retain`).
- **Errors** (append): `DEDUCTIONS_EXCEED_DEPOSIT`, `TOO_MANY_FILES` (409). **Audit**
  (append): `settlement.prepared`, `settlement.evidence_added`.
- **Tests:** `src/lib/settlement.test.ts` (AC10 math), `tests/db/checkout-prepare.test.ts`
  (AC8 incl. two concurrent prepares, AC10 figures from a real ledger with paid and unpaid
  invoices and a stay credit, AC4 cancel), `tests/db/checkout-evidence.test.ts` (AC9).

## Notes
- **Shared files:** `schema.ts`, `drizzle/`, `errors.ts`, `audit/actions.ts`,
  `export/registry.ts` (no new line: the module's array grows), `ledger/balances.ts` +
  `ledger/index.ts` (only if feature 6 has none), the documents owner check,
  `migrations.test.ts`.
- **Money:** never run headless.
- Can run in parallel with ticket 02 (different files except the shared append-only lists).
