---
type: ticket
id: bulk-import-04
feature: bulk-import
status: ready-for-agent
spec: docs/specs/bulk-import.md
depends_on: [bulk-import-02]
acs: [AC10]
---

# 04 Opening dues with provenance and control totals

An accountant loads the dues carried over from the old system; the commit refuses a total that
doesn't match the one they confirm, and each balance becomes a payable invoice with its ledger
entry.

## Steps
- **Schema** (migration + custom SQL): invoice kind and invoice line kind `opening_balance`
  (extend the check constraints); partial unique index on `invoices(org_id, resident_id) WHERE
  kind = 'opening_balance' AND status <> 'void'`; the existing invoice and ledger triggers
  unchanged.
- **Mapping** for `opening_balances` requires the cutover date, source (≤ 120) and note (≤ 500);
  the accountant may only choose this kind (`FORBIDDEN` otherwise), and needs `billing.invoice`
  on the property.
- **Dry run:** resident by phone (else email) in the organisation and the caller's scope
  (`RESIDENT_NOT_FOUND`, `AMBIGUOUS_RESIDENT`), amount > 0 (`OUT_OF_RANGE`), a live opening
  balance → `exists`, the same resident twice → `DUPLICATE_IN_FILE`; counts include the valid
  total in paise.
- **Commit** with `confirm {count, totalPaise}` → `TOTALS_MISMATCH` (409, new code) unless equal.
  Each row issues an `opening_balance` invoice through billing's numbering and snapshot
  (provenance in the snapshot) and posts `postTransaction` type `opening_balance`
  (`receivable` +, `revenue_rent` −, memo = provenance); audit `invoice.issued`; no late-fee
  job.
- **Billing touch points:** the PDF and the invoice pages label the kind "Opening balance" and
  show the provenance; `amountDue` treats it like an ad-hoc invoice; voiding uses billing's
  rules unchanged.
- **Confirm dialog** on the batch page: count and total from the old system, next to the dry
  run's.
- Tests (first): AC10 in full, including the bypass insert that the unique index refuses and
  `assertBillingInvariants`.

## Notes
- Shared files: `src/server/billing/*` (numbers, snapshot, PDF labels, invoice pages),
  `src/server/db/schema.ts` value lists, `errors.ts`. Coordinate with feature 6 (payments) if
  it is in flight: it must allocate payments to this kind like any invoice (spec D2).
- Feature 10's revenue reports must exclude ledger type `opening_balance` (spec D3): note it in
  that spec's progress, not in its files.
