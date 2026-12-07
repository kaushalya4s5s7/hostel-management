---
type: ticket
id: resident-portal-05
feature: resident-portal
status: ready-for-agent
spec: docs/specs/resident-portal.md
depends_on: [resident-portal-04]
acs: [AC9, AC10, AC11]
---

# 05 Dues, pay online and receipts (F15.1 payments, dues, receipts; F15 AC payment)

The resident sees their dues, pays selected invoices online through feature 6's adapter, and
downloads their receipts.

## Steps
- **Precondition:** feature 6 (payments-and-ledger) is merged into `integration`. Do not claim
  this ticket before. Read its spec for the exact names of the dues function, own payments and
  receipts reads, `startOnlinePayment`, the receipt route and the simulated checkout; adapt the
  names below, not the behaviour.
- **Reads** (`src/server/payments/portal.ts` or feature 6's module, `ledger.view` ◐ own):
  `ownDues(ctx)` (dues, advance credit, open invoices oldest due first), `listOwnReceipts(ctx,
  { page })` (20 per page), `ownPayment(ctx, paymentId)` (status for the return page;
  another resident's → `NOT_FOUND`).
- **Action** `payDuesOnlineAction` (`src/app/portal/payments/actions.ts`): `getPortalCtx`,
  then feature 6's `startOnlinePayment({ invoiceIds, idempotencyKey })`; on success
  `redirect(checkoutUrl)`; map `NOTHING_DUE`, `PROVIDER_UNAVAILABLE`, `NOT_FOUND`,
  `ORG_READ_ONLY` to the spec's messages. The idempotency key is generated when the form
  renders (hidden field).
- **Pages:** `/portal/payments` (dues summary, open invoices with labelled checkboxes, pay
  button, links), `/portal/payments/return` (status in `role="status"`, client re-check every
  3 s for 60 s through a server read, then stop), `/portal/receipts` (+ `loading.tsx`).
  Home's dues card (AC9) in the slot ticket 04 left. Documents links to Receipts.
- **Tests:** `tests/db/portal-payments.test.ts`: AC9 (dues equal feature 6's figure, order,
  overdue text, zero state), AC10 (simulated provider: the redirect target, a signed webhook
  via feature 6's test helper, return status succeeded / pending / failed, the same key twice
  → one payment, another resident's invoice → `NOT_FOUND` and no row, provider stub throwing →
  `PROVIDER_UNAVAILABLE`, `NOTHING_DUE`), AC11 (own receipts only, paging, another's receipt
  through the route → 404). Add the action-level `startOnlinePayment` cases to ticket 01's
  former and read-only tests.

## Notes
- **Shared files:** feature 6's payments module (read-only use; add `portal.ts` there only if
  feature 6 has no own-records reads), `src/app/portal/page.tsx` (dues card).
- Env: feature 6's `PAYMENT_PROVIDER` (default `simulated`) and webhook keys; none new.
- Money (ADR-006, invariant 2) is never computed here: the figures come from feature 6.
