---
type: ticket
id: payments-and-ledger-01
feature: payments-and-ledger
status: ready-for-agent
spec: docs/specs/payments-and-ledger.md
depends_on: []
acs: [AC1, AC2, AC3, AC4, AC5, AC6, AC7]
---

# 01 Offline payments, allocation, advance credit and real amounts due (F8.1, F8.2, F9.2)

The tracer. Behaviour you can observe: an accountant records a cash payment on the new
Payments page or from the resident page. The invoice turns `paid` (or `partially_paid`), its
amount due falls, the resident's dues fall, and an overpayment waits as advance credit that the
next invoice uses. Every later ticket reuses the payment write path built here
(`recordPaymentInTx`).

## Steps
- **Schema** (migrations **0049** generated `payments_core`, **0050** custom
  `payments_core_constraints`):
  - `payments`:
    - columns: `id, org_id, property_id, resident_id, method
      cash|bank_transfer|upi_offline|online, provider?, provider_order_id?,
      provider_payment_id?, checkout_url?, status pending|succeeded|failed|reversed,
      amount_paise, received_on?, requested_invoice_ids uuid[]?, expires_at?, failure_code?,
      reference?, note?, proof_document_id?, proof_status? pending|accepted|rejected,
      review_note?, reviewed_by?, reviewed_at?, receipt_number?, snapshot jsonb?,
      ledger_transaction_id?, reversed_at?, reversed_by?, reverse_reason?, pdf_stored_at?,
      reversed_pdf_stored_at?, recorded_by?, idempotency_key, created_at`;
    - every column ticket 03 and ticket 05 need exists now, so later tickets add no columns
      to this table;
    - checks: `amount_paise > 0 AND amount_paise <= 10^12`; reference required for
      bank/UPI offline; `receipt_number` set iff status is succeeded or reversed.
  - `payment_allocations(id, org_id, payment_id, invoice_id, amount_paise > 0, created_at,
    released_at?, released_by?, release_reason?)`, with composite keys to payments and invoices
    by org (copy billing's `*_id_org_key` pattern).
  - `receipt_sequences(org_id PK, next_number ≥ 1)`.
  - Unique indexes:
    - `(org_id, idempotency_key)` and `(org_id, receipt_number)`;
    - `(provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL`;
    - `(org_id, resident_id) WHERE method = 'online' AND status = 'pending'`, which gives one
      live online payment (used in ticket 03).
  - Indexes as in the spec's Non-functional section.
  - In 0050:
    - RLS enabled and forced on all three tables;
    - `app_rw` gets no DELETE or TRUNCATE on payments or allocations;
    - a trigger lets a payment change only in its status (the state machine of the spec's
      table, plus pending → failed for supersede and expiry), its set-once fields (receipt
      number, snapshot, ledger transaction, provider ids, checkout URL, review fields,
      reversal fields, PDF markers) and `failure_code`;
    - a trigger lets an allocation change only `released_*`, set once.
  - Add the tables to `tests/db/migrations.test.ts` in alphabetical order.
- **Module `src/server/payments/`:**
  - `allocate.ts`: `allocate(tx, payment, invoiceIds?)` (picked invoices first, then oldest
    due date, then number; open = cycle/adhoc/deposit, not void, amount due > 0; same
    property), `applyCredit(tx, orgId, residentId, propertyId)`, `releaseExcess(tx,
    invoiceId, actor)` (newest allocation first; split a partly released row into released +
    new row), and `syncInvoiceStatus(tx, invoiceIds)`.
  - `record.ts`: `recordPaymentInTx(tx, ctx, input)`. It locks in the spec's order (resident →
    invoices by id → payments → `receipt_sequences`), allocates, numbers, snapshots, posts the
    ledger (`cash_clearing` +, `receivable` −, type `payment`), audits and notifies. Then
    `recordOfflinePayment` (getCtx → Zod → `authorize(payment.record, property)` →
    idempotency lookup → `withTenant`).
  - `receipts.ts`: the next number and `RCT-%06d`.
  - `queries.ts`: the payment list (filters, 20 per page), payment detail, and allocations by
    invoice.
- **Billing seams** (small, named edits):
  - `balance.ts`: `allocatedPaise` sums live allocations (the doc comment says feature 6
    filled it in);
  - billing's issue path calls `applyCredit` for the issued resident and property, as one
    grouped "residents with credit in this chunk" query per chunk;
  - corrections, credits and the late-fee job call `releaseExcess` then `syncInvoiceStatus`
    after an adjustment is issued;
  - void raises `HAS_PAYMENTS` through `allocatedPaise`.
  - The billing tests must pass unchanged.
- **Notices:** an essential in-app kind `payment` in `src/lib/notifications.ts` (append), and
  `notify` for "Payment received: RCT-…" with fixed sentences.
- **Pages:**
  - `/o/[orgSlug]/payments`: tiles, list and filters;
  - `/payments/new`: resident search, open invoices with amounts due, live allocation preview
    (a read-only action), the reference field for bank and UPI, idempotency key;
  - `/payments/[paymentId]`: detail and allocations;
  - the "Payments" nav section (`ledger.view`, append in a `// payments` block);
  - the resident page's Payments panel (one import, one element);
  - the invoice page lists allocations, and the invoice list's status filter gains the paid
    statuses.
- **Errors and audit:** append `payment.recorded` to `AUDIT_ACTIONS`. No new error code in this
  ticket.
- **Tests:**
  - `tests/db/payments-offline.test.ts`: AC1, AC2, AC3 (including the cycle-run credit through
    the real engine and the cross-property case) and AC4;
  - `tests/db/payments-concurrency.test.ts`: AC5, with its own small pool as in allocation-02
    and billing-concurrency;
  - `tests/db/payments-immutability.test.ts`: AC6;
  - `tests/db/payments-billing-seams.test.ts`: AC7;
  - start `tests/support/payments.ts` with `assertPaymentInvariants(orgId)` (it extends
    `assertBillingInvariants`) and call it at the end of each test.

## Notes
- **Shared files touched** (appends in a `// payments` block): `src/server/db/schema.ts`,
  `drizzle/` 0049–0050, `src/server/audit/actions.ts`, `src/components/shell/nav-items.ts`,
  `src/lib/notifications.ts`, `tests/db/migrations.test.ts`. Small edits in
  `src/server/billing/` (`balance.ts`, `engine.ts`, `adhoc.ts`, `corrections.ts`, `credits.ts`,
  `latefee.ts`); keep each to a call into `src/server/payments`.
- The dependency rule: `billing` may import `payments/allocate`, and `payments` imports
  `billing/balance` and `ledger`. Avoid a cycle: put `applyCredit` and `releaseExcess` in a
  file that imports only `db`, `ledger` and `audit`, and check `.dependency-cruiser.cjs`.
- Lock order is the spec's. A cycle-run chunk already holds the resident, then invoices, so
  `applyCredit` only adds payments, and that order is compatible.
- ADR-006, ADR-008. `VITEST_MAX_WORKERS=2`.
