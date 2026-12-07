---
type: ticket
id: billing-05
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: [billing-04]
acs: [AC16, AC17, AC18, AC19]
---

# 05 Adjustments with approval, voids, transfer credits and late fees (F7.4, F7.2, A6)

Issued invoices are corrected only by new documents:
- manual adjustments, with maker-checker at the threshold;
- voids, with a reversing ledger transaction;
- automatic credits when a transfer ended a stay after its days were billed;
- one late fee per overdue invoice.

## Steps
- **Schema** (migrations **0037** generated `billing_corrections`, **0038** custom
  `billing_corrections_constraints`):
  - `invoice_corrections(id, org_id, invoice_id, kind adjustment|void, line_kind?,
    amount_paise, reason, status pending_approval|applied|rejected, requested_by,
    requested_role, decided_by?, decided_at?, decision_note?, result_invoice_id?,
    idempotency_key, created_at; UNIQUE(org_id, idempotency_key))`, with RLS forced;
  - the late-fee index `UNIQUE(adjusts_invoice_id) WHERE adjustment_reason = 'late_fee' AND
    status <> 'void'` on `invoices`.
- **Services** (`src/server/billing/corrections.ts`):
  - `createAdjustment` ✱ (rules and codes as in the spec; below `APPROVAL_THRESHOLD_PAISE`
    applied at once, else pending);
  - `voidInvoice` (`HAS_ADJUSTMENTS`; `HAS_PAYMENTS` through `balance.ts`'s allocation sum,
    which is 0 for now; threshold by total; reversing ledger transaction; the cycle key is
    freed by the status);
  - `approveCorrection` / `rejectCorrection` (`SELF_APPROVAL_NOT_ALLOWED`; every rule
    re-checked under lock).
  - Every write locks the resident, then the invoices in id order, then the sequence.
  - Audit `invoice.adjusted`, `invoice.voided`, `correction.requested`, `correction.approved`,
    `correction.rejected`.
- **Credits** (`src/server/billing/credits.ts`):
  - `reconcileEndedStay(tx, stayId, actor)`: for an ended stay whose coverage passes its end,
    one `stay_credit` adjustment per invoice that billed those days, each line mirroring a
    billed line pro rata (`−roundHalfUp(line, overlap, line_days)`), with the adjusted total
    clamped ≥ 0. Audit `invoice.credited`;
  - the run calls it for every resident it examines, including residents with only ended
    stays in the property, so the cursor query must include them;
  - exported for feature 7.
- **Late fee:**
  - the engine and ad-hoc path: a cycle invoice whose snapshot late fee > 0 enqueues
    `billing.late_fee` (dedup `late_fee:<invoiceId>`, `run_after` = start of `late_fee_from`
    in the property's time zone), and the handler is registered here;
  - the handler locks the resident and then the invoice. It does nothing if the invoice is void,
    already has a late fee, or has an amount due ≤ 0;
  - a read-only organisation → re-enqueue for +1 day; a closed one → done without a fee;
  - otherwise it issues the adjustment (line `late_fee`, the snapshot amount, system actor) and
    audits `invoice.late_fee_added` with the job id as correlation id.
- **Amount due:** `amountDue` now adds the non-void adjustments.
- **UI:**
  - on the invoice page: "Adjust" (line kind, amount ±, reason; it shows "needs a second
    approver at or above ₹25,000"), "Void" (reason), and the list of adjustments with links;
  - `/billing/approvals` (pending corrections with approve and reject dialogs);
  - the Billing page tile "Corrections pending".
- **Errors** (append): `ADJUSTMENT_EXCEEDS_TOTAL` (409), `HAS_ADJUSTMENTS` (409),
  `HAS_PAYMENTS` (409), `SELF_APPROVAL_NOT_ALLOWED` (403).
- **Env** (append): `APPROVAL_THRESHOLD_PAISE` (2500000, ≥ 0). It is already in doc 09 §9.5
  for features 6–7; billing introduces it.
- **Tests:**
  - `tests/db/billing-corrections.test.ts` (AC16, AC17);
  - `tests/db/billing-transfer.test.ts` (AC18: the spec's exact numbers, the second pass with
    no new credit, a cross-property transfer, the invariant helper);
  - `tests/db/billing-late-fee.test.ts` (AC19: fake clock at the boundary instant in
    `Asia/Kolkata`, re-enqueue, two concurrent executions, fully credited, void, fee 0,
    read-only deferral);
  - append the four actions to `SERVER_ACTIONS` and the seven audit cases to `AUDIT_CASES`.

## Notes
- **Shared files:** `schema.ts`, `drizzle/` 0037–0038, `errors.ts`, `env.ts`,
  `audit/actions.ts`, the isolation test, `migrations.test.ts`, `jobs/handlers.ts`.
- **Money and approval (CLAUDE.md):** never run this ticket headless (`scripts/loop.sh`).
- A void of an adjustment invoice is allowed (e.g. a wrong late fee). It frees the late-fee
  slot, but the job has already finished, so no new fee is charged.
