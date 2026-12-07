---
type: ticket
id: payments-and-ledger-05
feature: payments-and-ledger
status: ready-for-agent
spec: docs/specs/payments-and-ledger.md
depends_on: [payments-and-ledger-02, payments-and-ledger-03]
acs: [AC18, AC19, AC20, AC21]
---

# 05 Payment claims with proof review, provider settlements and the reconciliation page (F8.2, F9.2, F9.3)

Behaviour you can observe:
- a resident who paid by UPI to the owner's account uploads a screenshot and reports the
  payment, and an accountant accepts or rejects it;
- the accountant fetches provider settlements, and fees post to the ledger;
- the reconciliation page lists every piece of unmatched money, including a payment whose
  webhook was lost, which a manual match then recovers.

## Steps
- **Env** (append): `PAYMENT_CLAIMS_MAX_PENDING` (3) and `SETTLEMENT_EXPECTED_DAYS` (3).
- **Schema** (migrations **0053** generated `provider_settlements`, **0054** custom):
  - `provider_settlements(id, org_id, provider, settlement_ref, provider_payment_id,
    gross_paise, fee_paise, tax_paise, net_paise, settled_on, notes_org boolean,
    matched_payment_id?, matched_by?, matched_at?, fee_transaction_id?, created_at)`;
  - unique `(org_id, provider, settlement_ref, provider_payment_id)`, and
    `UNIQUE(matched_payment_id) WHERE matched_payment_id IS NOT NULL`;
  - forced RLS; no DELETE; the match fields are set once.
  - In 0054:
    - `ledger_transactions_type_valid` gains `provider_fee`. Drop the check and add it again
      in a new migration; never edit 0033/0034;
    - `documents_owner_type_valid` gains `payment`;
    - `LEDGER_TRANSACTION_TYPE_VALUES` gains it too (append).
- **Claims** `src/server/payments/claims.ts`:
  - `requestProofUpload` / `confirmProofUpload` (copy `maintenance/photos.ts`: `owner_type =
    'payment'`, kind `payment_proof`, the type allow-list, magic numbers, `MAX_UPLOAD_BYTES`);
  - `submitPaymentClaim` ✱ (the pending-claim count under the resident lock →
    `TOO_MANY_CLAIMS`);
  - `reviewPaymentProof`: accept calls `recordPaymentInTx`'s success path with `received_on =
    paidOn`; reject sets `failed` and `rejected` with the note;
  - the proof route `GET /api/payment-proofs/[documentId]` (copy `/api/ticket-photos`;
    support operators get 404; staff downloads audited `document.viewed`).
  - Portal: the "I paid another way" form, and claim status with the rejection note on
    `/portal/payments`.
- **Settlements** `src/server/payments/settlements.ts`:
  - `syncProviderSettlements`:
    1. validate the range;
    2. call `fetchSettlements` outside any transaction;
    3. in one `withTenant`, look up the provider payment ids among the organisation's online
       payments in one query;
    4. store the rows that belong to the organisation (`ON CONFLICT DO NOTHING`);
    5. match automatically and post `provider_fee`;
    6. write one audit row with the counts.
  - `matchProviderSettlement`: `ALREADY_MATCHED`, `SETTLEMENT_AMOUNT_MISMATCH`, offline →
    `INVALID_TRANSITION`. A pending or failed payment is confirmed through ticket 03's
    success path, with the settlement id as correlation.
  - Append the error codes `ALREADY_MATCHED`, `SETTLEMENT_AMOUNT_MISMATCH`, `TOO_MANY_CLAIMS`
    (409 each).
- **Reconciliation** `src/server/payments/reconciliation.ts`:
  - one function per list (the spec's seven kinds), each a single scoped query, plus
    `reconciliationCounts` with the same `WHERE` clauses (share the SQL fragment, so count =
    rows);
  - the page `/o/[orgSlug]/payments/reconciliation`: tiles, lists, the Review dialog for claims,
    "Fetch settlements" (date range) and "Match" (payment picker), the controls only for
    `reconciliation.manage`;
  - the Payments tile "Items to reconcile".
- **Audit:** append `payment.claimed`, `payment.proof_reviewed`, `provider_settlement.synced`,
  `provider_settlement.matched`.
- **Tests:**
  - `tests/db/payments-claims.test.ts` (AC18);
  - `tests/db/payments-settlements.test.ts` (AC19, AC20): the fake provider returns the
    spec's four rows; another organisation's row is never stored in either organisation;
  - `tests/db/payments-reconciliation.test.ts` (AC21): one fixture for each kind, a fake clock
    at `SETTLEMENT_EXPECTED_DAYS` ± 1 ms, and the scope case.

## Notes
- The `documents` table belongs to residents. This ticket only adds the owner type through a
  migration and its own queries filtered on `owner_type = 'payment'`. The residents code
  already filters `owner_type = 'resident'`: check it.
- **Shared files touched:** `src/server/env.ts`, `src/server/errors.ts`,
  `src/server/audit/actions.ts`, `src/server/db/schema.ts` (two value lists and one table),
  `drizzle/` 0053–0054, `tests/db/migrations.test.ts`.
- The fee posting has no resident (`resident_id` null), so statements don't show it.
  `assertPaymentInvariants` must allow it.
