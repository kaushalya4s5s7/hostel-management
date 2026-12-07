---
type: ticket
id: checkout-and-settlement-05
feature: checkout-and-settlement
status: ready-for-agent
spec: docs/specs/checkout-and-settlement.md
depends_on: [checkout-and-settlement-04]
acs: [AC14, AC15]
---

# 05 Record the refund once, never more than refundable (F10 AC)

The PRD's acceptance criterion end to end: deposit 10,000 minus 2,000 authorised deductions
yields 8,000 refundable; the refund is recorded once, a retry returns it, a duplicate is
refused, and the ledger's deposit liability returns to zero.

## Steps
- **Schema** (one generated, one custom `checkout_refunds_constraints`):
  `refunds(id, org_id, settlement_id, amount_paise, method cash|bank_transfer|upi, reference?,
  paid_on, recorded_by, recorded_role, recorded_at, ledger_transaction_id, idempotency_key)`;
  `UNIQUE(settlement_id)`, `UNIQUE(org_id, idempotency_key)`, `CHECK(amount_paise > 0)`, no
  UPDATE or DELETE (trigger and grants); RLS forced; `migrations.test.ts`.
- **Service** `src/server/settlement/refund.ts`: `recordRefund` ✱:
  - lock resident, then settlement; `NOT_APPROVED`, `ALREADY_REFUNDED`,
    `REFUND_EXCEEDS_BALANCE`, `VALIDATION_FAILED` (amount < R, reference, `paidOn`);
  - one `refund` ledger transaction (`deposit_liability +(H − Q − O)`, `receivable +C`,
    `cash_clearing −R`), then check the resident's `deposit_liability` balance ≤ 0 before
    commit; status `refunded`; `notify()` (dedup `settlement:<id>:refunded`);
  - a retry with the same key returns the first refund; a unique violation on
    `settlement_id` maps to `ALREADY_REFUNDED`;
  - audit `refund.recorded`.
- **UI:** "Record refund" dialog on the stay checkout page (amount prefilled with R, method,
  reference, date; idempotency key), the Checkout tile "Refunds to record", the refund in the
  portal.
- **Export:** the `refunds` entry (idempotency key omitted; purge `retain`).
- **Errors** (append): `REFUND_EXCEEDS_BALANCE`, `ALREADY_REFUNDED`, `NOT_APPROVED` (409).
  **Audit** (append): `refund.recorded`.
- **Tests:** `tests/db/checkout-refund.test.ts`:
  - AC14 in full, including five concurrent refunds with different keys on separate
    connections and the `app_rw` unique/immutability checks;
  - the PRD sample from notice to refund in one test (notice → exit → prepare 1,500 + 500 →
    submit → approve by an accountant → refund 8,000), asserting R = 8,000 at each step;
  - AC15: `assertSettlementInvariants(orgId)` after every scenario of tickets 03–05.

## Notes
- **Shared files:** `schema.ts`, `drizzle/`, `errors.ts`, `audit/actions.ts`,
  `migrations.test.ts`, the test helper.
- **Money:** never run headless.
- Refunds are records only; no payment provider call (spec Out of scope).
