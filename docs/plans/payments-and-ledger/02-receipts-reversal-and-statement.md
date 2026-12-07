---
type: ticket
id: payments-and-ledger-02
feature: payments-and-ledger
status: ready-for-agent
spec: docs/specs/payments-and-ledger.md
depends_on: [payments-and-ledger-01]
acs: [AC8, AC9, AC10, AC28]
---

# 02 Receipt PDF, reversal, resident statement and portal Payments page (F8.2, F9.1, F9.3)

Behaviour you can observe:
- staff and the resident download a receipt;
- an accountant reverses a mistaken cash payment and the dues come back exactly;
- staff and residents read a statement whose running dues end at the resident's dues, with
  voids and reversals as rows of their own;
- the resident has a Payments page in the portal.

## Steps
- **Receipt PDF:**
  - `src/server/payments/receipt-pdf.tsx`: React-PDF from the snapshot, A4, "Rs.", and
    `creationDate` = the received date, so the bytes are deterministic, as in
    `billing/pdf.tsx`;
  - `receiptPdfUrl`: lock the payment row; key `org/<orgId>/receipts/<paymentId>` or
    `…/<paymentId>-reversed`; set `pdf_stored_at` / `reversed_pdf_stored_at` once; 60 s
    attachment URL;
  - route `GET /api/receipts/:paymentId/pdf?org=`: one 404 body for every refusal, and 404
    for a pending or failed payment; copy `src/app/api/invoices/[invoiceId]/pdf`.
- **Reversal** (`reversePayment`, `payment.reverse`):
  - offline and succeeded only;
  - lock resident → invoices → payment;
  - `reverseTransaction` of the payment's ledger transaction;
  - release every live allocation with reason `payment_reversed`, then `syncInvoiceStatus`;
  - audit `payment.reversed`; a notice;
  - errors `ALREADY_REVERSED` (append to `errors.ts`, 409) and `INVALID_TRANSITION` for
    online;
  - the "Reverse" dialog on the payment page (reason required, `payment.reverse` only).
- **Statement:**
  - `src/server/payments/statement.ts`: `residentStatement(tx, residentId, page)`.
    - It is one query over `ledger_transactions` ⋈ Σ `receivable` entries per transaction for
      the resident, oldest first, with the opening balance of the page (Σ before it) in the
      same query.
    - Source labels come from `source_type`/`source_id`: invoice number and kind, adjustment
      reason, payment receipt number and method, and the reversal's target.
    - Totals: dues and deposit held.
  - Pages: `/o/[orgSlug]/residents/[residentId]/statement` (`ledger.view` on the resident's
    property) and the portal Statement on `/portal/payments/statement`.
- **Portal:**
  - `/portal/payments`: dues, credit and deposit held; own payments with receipt downloads;
    the claim status column (it stays empty until ticket 05);
  - `/portal/payments/[paymentId]`: detail. Ticket 03 adds the live status refresh;
  - "Payments" in `PORTAL_NAV` (append).
- **Audit:** append `payment.reversed`.
- **Tests:**
  - `tests/db/payments-receipts.test.ts` (AC8): copy the invoice-PDF test's refusal list;
  - `tests/db/payments-reversal.test.ts` (AC9): including credit spent on a later invoice;
  - `tests/db/payments-statement.test.ts` (AC10): the spec's mixed history, paging across the
    running balance, other resident and out of scope;
  - `tests/db/payments-portal.test.ts` (AC28).

## Notes
- **Shared files touched:** `src/server/errors.ts`, `src/server/audit/actions.ts`, the portal
  nav, `src/app/api/receipts/` (new).
- `FileStorage.putObject` exists (billing-06); the compute role already has `s3:PutObject` on
  `org/*`.
- The statement reads only the ledger and source numbers. It never recomputes from invoices,
  so a mismatch shows up in AC22's invariant helper, not here.
