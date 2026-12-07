---
type: spec
feature: payments-and-ledger
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/payments-and-ledger/
adrs: [ADR-005, ADR-006, ADR-008, ADR-009, ADR-011, ADR-016, ADR-023, ADR-024]
requirements: [F8.1, F8.2, F8.3, F9.1, F9.2, F9.3, N2, N4, N8, N11, N12, A4, A6]
---

# Spec: Payments and ledger

## Problem and why now
Billing (feature 5) issues invoices and posts them to the ledger, but nothing records the money
that comes back. Every invoice stays `issued` and its amount due never falls. Operators keep
cash books and UPI screenshots beside the app. They can't say who has paid, and they can't
show a resident why a balance is what it is. PRD FR-08 and FR-09 ask for:
- online payment (UPI, card, bank) through a provider, and offline cash or transfer;
- partial and advance payments, receipt history and payment-proof review;
- success only from provider confirmation, never a screenshot;
- states pending, succeeded, failed and reversed, and no card storage;
- allocation to invoices, matching of provider settlements and a list of what doesn't match;
- a resident ledger that shows charges, credits, deductions, receipts and adjustments;
- corrections appended, deposits kept as a separate liability, overrides restricted, and gross
  and net provider fees reconciled.

The acceptance criteria are:
- duplicate callbacks create one payment;
- a partial payment leaves the correct dues;
- the receipt is downloadable;
- unmatched money is flagged;
- the ledger agrees with invoices and receipts;
- historical revisions are visible.

Settlement at checkout (7), the portal home (9), reports (10), dues reminders (communications
part 2) and opening balances (12) all read payments and dues, so payments come next.

This is fixed when:
- an accountant records a cash payment and the invoice shows paid with a receipt;
- a resident pays online through the simulated provider (or Razorpay test mode) and the payment
  appears exactly once, however often the provider calls back;
- the accountant's reconciliation page lists every online payment that the provider hasn't
  settled, and every settlement that doesn't match;
- a resident's statement adds up to their dues.

## Scope
- **In:**
  - offline payments recorded by staff (cash, bank transfer, offline UPI), with an optional
    proof file and an idempotency key;
  - allocation to invoices: oldest due first, or invoices the recorder picks; partial
    payments; advance credit that is applied automatically to later invoices of the property;
  - real `amountDue`, `allocatedPaise` and invoice statuses (`partially_paid`, `paid`), and
    billing's `HAS_PAYMENTS`;
  - over-allocation release when a credit, an adjustment or a stay credit lowers a paid
    invoice;
  - gap-free receipt numbers, the receipt snapshot and the receipt PDF;
  - payment reversal (offline by staff; online only from a verified provider event);
  - the resident ledger statement (staff and portal), with deposit held shown apart;
  - online payments through a provider adapter:
    - a `simulated` provider with an in-app hosted checkout and HMAC-signed webhooks;
    - a `razorpay` provider in test mode (Payment Links, signed webhooks, settlement recon);
    - one contract suite for both; no network in tests;
  - the signed webhook route, its event log and the payment state machine, plus the expiry of
    abandoned online payments (a job);
  - payment claims: a resident reports an offline payment with a proof file and staff review
    it (the PRD's "proof review");
  - provider settlements: fetching them, automatic and manual matching, and posting provider
    fees;
  - the reconciliation page (unmatched money and review queues);
  - in-app notices to the resident (communications part 1's `notify`);
  - the permission matrix, isolation, audit, read-only, the export registry and the demo
    seed.
- **Out (explicitly):**
  - refunds of any kind, through the provider or by hand. Deposit refunds are feature 7.
    Refunding advance credit is also feature 7 (the dues offset and refund).
  - live payments (TD9, ADR-009), per-organisation merchant accounts and Razorpay Route.
  - receipt and payment email, and the "stop reminders on payment" rule. Both belong to
    communications part 2, which reads `amountDue`.
  - finance reports, the cash/accrual views and CSV/Excel exports (feature 10).
  - opening balances and historical payment import (feature 12).
  - the portal home's dues tile (feature 9). This feature adds the portal Payments page and a
    Pay button on the portal invoices.
  - moving advance credit between properties: credit stays in the property where it was
    received (Decision D7).
  - maker-checker on payment reversals (Decision D9).
  - card or bank details: none are stored, ever (N11).
  - a scheduled settlement fetch: an accountant starts it by hand (Decision D13).
  - Playwright tests (standing rule).

## Behaviour (what, not how)
**Words** (GLOSSARY, plus this feature's additions, which ticket 06 writes there):
- A *payment* is money received from a resident. Its *method* is `cash`, `bank_transfer`,
  `upi_offline` or `online`.
- A *payment claim* **[added]** is a payment a resident reports, with a proof file. It is
  `pending` until staff review the proof. Avoid: "proof payment".
- An *allocation* is the part of a payment applied to one invoice.
- *Advance credit* is the part of a succeeded payment not allocated to any invoice.
- A *receipt* is the numbered, immutable record of a succeeded payment (`RCT-000001`).
- A *checkout* is the provider's hosted page for one online payment. Avoid: order (a provider
  word).
- A *provider event* is one verified webhook call.
- A *provider settlement* is one row of the provider's payout: gross, fee, tax and net for one
  provider payment.
- The *statement* is the resident ledger as a resident or staff member reads it.

**Permissions** (doc 03 §3.5, unchanged; no new permission; every write is classified `write`
already):

| Permission | Who | What it allows here |
|---|---|---|
| `payment.record` | owner, admin, accountant; resident ◐ | Staff: record offline payments, review claims. Resident: start an online payment, submit a claim, for their own dues only |
| `payment.reverse` | owner, accountant | Reverse an offline payment |
| `reconciliation.manage` | owner, accountant | Fetch and match provider settlements |
| `ledger.view` | owner, admin, accountant; resident ◐ | Every read: payment lists and detail, receipts, statement, reconciliation page, proof files |

- Warden and maintenance hold none of them. The Payments section is hidden for them and its
  pages return 403.
- Property scope applies everywhere. A payment, claim, settlement or proof of a property
  outside the caller's scope is `NOT_FOUND`.
- A support operator under a grant reads payments and the statement (`ledger.view` is a
  support view permission), but never proof files (they show bank details and faces, like ID
  proofs), and never writes.

### F8.1, F8.2 Offline payments and allocation
- **Record** (`recordOfflinePayment` ✱, `payment.record`).
  - Input:
    - residentId and propertyId (default: the property of the resident's current stay);
    - amountPaise (> 0, ≤ 10^12);
    - method (`cash`, `bank_transfer`, `upi_offline`);
    - receivedOn (a property date, not in the future);
    - reference: required for `bank_transfer` and `upi_offline` (the UTR, 1–64 characters),
      optional for cash;
    - note (≤ 500 characters);
    - proofDocumentId (optional);
    - invoiceIds (optional, 1–20);
    - idempotencyKey.
  - The resident must have, or have had, a checked-in stay in the property, else
    `VALIDATION_FAILED`. An invoice id that isn't the resident's open invoice in that property
    is `NOT_FOUND`.
  - The payment is `succeeded` at once. In the same transaction:
    - the payment is allocated;
    - it gets the next receipt number and a snapshot;
    - it posts one ledger transaction (type `payment`): `cash_clearing` +amount and
      `receivable` −amount, for the resident;
    - one audit row `payment.recorded`;
    - an in-app notice to the resident if they have a portal account.
  - A retry with the same key returns the first payment and writes nothing. That includes the
    same key with a different body (ADR-008).
- **Allocation** (F9.2). Within the payment's property:
  - first to the invoices named in `invoiceIds`, in the order given;
  - then to the resident's other open invoices, oldest due date first (then by number);
  - *Open* means a `cycle`, `adhoc` or `deposit` invoice that isn't void and has an amount
    due > 0. An adjustment is never allocated to: it changes the invoice it adjusts;
  - each allocation is at most that invoice's amount due;
  - what is left is advance credit.
- **Advance credit is applied automatically** **[added]**:
  - whenever an invoice is issued for the resident in the property (a cycle run, an ad-hoc or
    deposit invoice), in the issuing transaction;
  - whenever credit is released (below);
  - the oldest payment's credit goes first, to open invoices oldest due first.
  - Credit never crosses properties (Decision D7).
- **Invoice status** follows its allocations (doc 04 invariant 4):
  - `issued` when nothing is allocated;
  - `partially_paid` when something is allocated and the amount due is > 0;
  - `paid` when something is allocated and the amount due is 0;
  - a void stays void.
- **Amount due** (`amountDue`, billing's seam) = total + Σ live adjustments − Σ live
  allocations. `allocatedPaise` now reads live allocations. These two functions and the status
  rule are the only reads of what an invoice still asks for.
- **Released allocation** **[added]**:
  - a negative adjustment, a stay credit or a voided late fee can lower an invoice's adjusted
    total below what is allocated to it;
  - the excess is then released, newest allocation first, back to its payment's advance
    credit, and applied again at once to the resident's other open invoices;
  - allocations are never deleted. A release marks the row released (who, when, why) and,
    when only part goes, adds a new row for the part that stays;
  - billing's adjust, credit and late-fee paths call this through one seam.
- **Void** of an invoice with live allocations → `HAS_PAYMENTS` (billing's reserved code is now
  raised). To move a payment, reverse it and record it again, or adjust the invoice down.
- **Late fee:** the billing job already skips an invoice whose amount due is 0, so a paid
  invoice gets none.
- **Lock order** (no deadlocks, extends billing's):
  1. the resident row;
  2. invoices, in id order;
  3. payments, in id order;
  4. the organisation's `receipt_sequences` row last.

  Billing's run → resident → invoices → `invoice_sequences` order is compatible: payment code
  never takes `invoice_sequences`, and billing never takes `receipt_sequences`.

### F8.2 Receipts
- **Numbers.** `RCT-000001`, … per organisation, gap-free, from `receipt_sequences`. A number
  is given only when a payment succeeds. Pending and failed payments have none.
- **Snapshot** (P34). The payment stores everything its receipt shows:
  - organisation, property (name, address) and resident (name, phone masked to the last 4
    digits);
  - amount, method, reference, received on, and who recorded it (staff name, or "Online" with
    the provider's payment id);
  - each allocation (invoice number and amount) and the advance credit.
- **Route** `GET /api/receipts/:paymentId/pdf?org=<slug>`. It follows the invoice PDF exactly
  (ADR-011, ADR-016):
  - staff need `ledger.view` on the property; a resident gets their own receipts;
  - 302 to a 60 s presigned attachment `RCT-000123.pdf`;
  - rendered once from the snapshot and stored privately; two first downloads store one
    object;
  - a reversed payment serves a separate PDF marked REVERSED;
  - every refusal is the same 404 body;
  - 503 `INTERNAL` when storing fails;
  - not audited.
- **Receipt history.** Staff see it on the payment list and the resident page's Payments
  panel; the resident on `/portal/payments`.

### F9.3 Reversal
- **Action** (`reversePayment`, `payment.reverse`: paymentId, reason (required, ≤ 500
  characters)).
  - Only a `succeeded` offline payment can be reversed. An online one → `INVALID_TRANSITION`:
    only the provider can reverse it, through a verified refund or dispute event.
  - A payment that is already reversed → `ALREADY_REVERSED`.
  - Effect:
    - the status becomes `reversed`, with who, when and why;
    - the payment's ledger transaction is reversed once (`reverses_transaction_id`);
    - every live allocation is released, and the invoices' statuses are recomputed;
    - one audit row `payment.reversed`;
    - an in-app notice to the resident.
  - The payment and its receipt stay. The receipt now has a REVERSED PDF.
- **Advance credit spent elsewhere.** A reversal releases allocations wherever the payment
  went, so the dues come back exactly as they were before the payment.

### F9.1 Resident ledger (statement)
- **Reads** (`ledger.view`):
  - staff: `/o/[orgSlug]/residents/[residentId]/statement`;
  - resident: `/portal/payments` → "Statement".
- **One row per ledger transaction of the resident**, oldest first, paged 20 at a time with
  the opening balance carried. Each row has:
  - the date, a description from its source (invoice `INV-…` and kind, adjustment and reason,
    late fee, stay credit, void, payment `RCT-…` and method, reversal, provider event);
  - the change to dues (Σ `receivable` entries) and the running dues;
  - a link to the invoice or receipt.
- **Historical revisions are visible** (F9 AC). A void and a reversal are rows of their own,
  linked to the row they undo. The original row stays as it was.
- **Totals:**
  - dues = Σ `receivable` (negative = advance credit, shown as "Credit");
  - **deposit held** = −Σ `deposit_liability`, shown apart from dues. A deposit is never
    revenue and never dues.
- **Only this resident's rows.** Staff see them only for a resident in their property scope;
  the resident sees their own. No other resident's name appears.

### F8.1, F8.3 Online payments
- **Provider adapter** (ADR-009, refined by ADR-025 (proposed) below). `PaymentProvider` has:
  - `createCheckout({orgId, paymentId, amountPaise, description, returnUrl, expiresAt})` →
    `{providerOrderId, checkoutUrl}`;
  - `verifyWebhook(rawBody, headers)` → boolean (HMAC-SHA256, constant-time compare);
  - `parseEvent(rawBody, headers)` → a normalised event: eventId, kind (`succeeded`,
    `failed`, `reversed` or `ignored`), orgId, paymentId, providerOrderId, providerPaymentId,
    amountPaise, feePaise?;
  - `fetchSettlements({from, to})` → provider settlement rows.
  - `PAYMENT_PROVIDER` selects one (default `simulated`). Only the selected provider's webhook
    path is live; any other `:provider` → 404.
- **Start** (`startOnlinePayment` ✱, resident self through `payment.record` ◐).
  - Input: invoiceIds (1–20; default all the resident's open invoices in one property),
    amountPaise? (a partial amount from ₹1 up to the selected invoices' amount due), and an
    idempotencyKey.
  - Staff can't start one (`FORBIDDEN`): staff record offline payments.
  - Nothing due on the selection → `NOTHING_DUE`.
  - Advance online payments are not offered (Decision D8).
  - Steps:
    1. A transaction writes a `pending` online payment: amount, the requested invoice ids and
       `expires_at = now + ONLINE_PAYMENT_EXPIRY_MINUTES`. It enqueues the expiry job (dedup
       `payment_expire:<id>`) and audits `payment.started`.
    2. The provider's `createCheckout` is called **outside any database transaction**.
    3. A second transaction stores `provider_order_id` and the checkout URL.
  - If the provider call fails, the payment becomes `failed` with `PROVIDER_UNAVAILABLE`, and
    the action answers `PROVIDER_UNAVAILABLE`. The page says that offline payment is still
    possible.
  - **One live online payment per resident** **[added]**. Starting another while one is
    `pending`:
    - the same key returns it;
    - a new key marks the old one `failed` (`SUPERSEDED`) and starts a new one.
    - A late success for a superseded payment is still recorded (below).
  - The action returns the checkout URL. The client navigates to it with
    `window.location.assign`, because the CSP's `form-action 'self'` blocks a form redirect to
    the provider.
- **Simulated checkout** **[added] A4**:
  - `GET /simulated-checkout/[paymentId]` (signed-in payer only; 404 for anyone else, and when
    `PAYMENT_PROVIDER` isn't `simulated`) shows the amount and three buttons: Pay, Fail, and
    Pay and send twice.
  - `POST /api/simulated-provider/checkout/:orderId` builds the provider event, signs it with
    `PAYMENT_WEBHOOK_SECRET` and hands the signed body to **the same webhook handler** the route
    uses, in process. It then answers 303 to `/portal/payments/[paymentId]`.
  - Once a payment has expired, the checkout answers "This payment has expired".
- **Razorpay test mode:**
  - a checkout is a Payment Link created with `fetch` and Basic auth (no SDK, no
    `checkout.js`, no CSP change);
  - the link carries `notes: {org_id, payment_id}`, `expire_by` and a `callback_url` to the
    portal payment page;
  - webhooks are `payment_link.paid` (success), `payment_link.expired` and `payment_link.cancelled`
    (failed), `payment.failed`, and `refund.processed` / `payment.dispute.lost` (reversed);
    the rest are ignored;
  - the signature is `X-Razorpay-Signature`, and the event id is `X-Razorpay-Event-Id`.
- **The return page** (`/portal/payments/[paymentId]`) only *shows* the status, and refreshes
  while it is `pending`. No query string, redirect or screenshot changes a payment (F8.3).
- **Webhook route** `POST /api/webhooks/payments/:provider`:
  - The raw body is limited to 64 KB (larger → 400). The signature is verified on the raw
    bytes; a bad or missing signature → 401, with nothing stored and a log line (provider,
    client address, request id).
  - A malformed body with a valid signature → 400.
  - The organisation and payment come only from the verified event's notes (ADR-005). An
    unknown organisation, a purged one, or a payment not in that organisation → 200
    `{"status":"ignored"}`, logged, nothing stored, so the provider stops retrying.
  - Otherwise, inside that organisation's `withTenant`:
    - the event is inserted into `payment_events` (unique per organisation, provider and event
      id). A duplicate → 200 `{"status":"duplicate"}` and nothing else;
    - the payment is locked and the state machine applied. The event row records the outcome
      (`applied`, `no_change`, or an error code).
  - It answers 200 quickly; no provider network call happens in the request.
  - Stored events keep the parsed fields and a SHA-256 of the body, **never the raw payload**:
    Razorpay payloads carry the payer's email and phone.
- **State machine** (F8.3), applied only from verified provider events, the expiry job and
  matching:

  | From | Event | To | Effect |
  |---|---|---|---|
  | pending | succeeded, amount equal | succeeded | allocation (the requested invoices first, then oldest due), receipt, ledger, audit `payment.succeeded` (system actor), resident notice |
  | pending | succeeded, amount differs | pending | event error `AMOUNT_MISMATCH`, flagged on the reconciliation page; nothing posted |
  | pending | failed | failed | audit `payment.failed`, with the provider's reason code (no free text) |
  | failed (expired, superseded, provider-failed) | succeeded, amount equal | succeeded | **late capture** **[added]**: the provider took the money, so it is recorded as above |
  | succeeded | succeeded | — | `no_change` |
  | succeeded | reversed | reversed | as the reversal above, audit `payment.reversed` (system actor) |
  | reversed | any | — | `no_change` |

- **Expiry job** (`payments.expire_online`, run at `expires_at` + 5 minutes):
  - a payment still `pending` becomes `failed` (`EXPIRED`), audited `payment.failed` (system
    actor);
  - any other state is left alone.
- **Provider fees** come only from provider settlements (below), never from the client.

### F8.2 Payment claims and proof review
- **Submit** (`submitPaymentClaim` ✱, resident self through `payment.record` ◐).
  - Input:
    - amountPaise (> 0, ≤ 10^12);
    - method (`bank_transfer`, `upi_offline`, `cash`);
    - paidOn (not in the future);
    - reference (required except for cash);
    - note? (≤ 500 characters);
    - proofDocumentId (required);
    - idempotencyKey.
  - The proof is uploaded first. It follows the ticket-photo pattern: a `documents` row with
    `owner_type = 'payment'` and kind `payment_proof`, PDF/JPEG/PNG/WebP, `MAX_UPLOAD_BYTES`,
    magic-number check, private.
  - The claim is a `pending` payment with `proof_status = pending`. It has no receipt and no
    ledger posting yet. Audit `payment.claimed`.
  - At most `PAYMENT_CLAIMS_MAX_PENDING` pending claims per resident → `TOO_MANY_CLAIMS`
    **[added]**.
- **Review** (`reviewPaymentProof`, `payment.record` staff: paymentId, decision `accept` or
  `reject`, note (required to reject, ≤ 500 characters)).
  - Accept → `succeeded` with `received_on = paidOn`, allocation, receipt, ledger, audit
    `payment.proof_reviewed`, and a resident notice.
  - Reject → `failed` with `proof_status = rejected`, audit `payment.proof_reviewed`, and a
    resident notice with the note.
  - A claim that is no longer pending → `INVALID_TRANSITION`.
- **Proof file route** `GET /api/payment-proofs/:documentId?org=<slug>`:
  - 302 to a 60 s presigned attachment;
  - staff with `ledger.view` in scope, or the claim's resident, may download it;
  - every refusal, and a support operator, gets the same 404;
  - each staff download is audited `document.viewed`, like an ID proof.
- A staff-recorded offline payment may carry a proof file too. It needs no review.

### F9.2, F9.3 Provider settlements and reconciliation
- **Fetch** (`syncProviderSettlements`, `reconciliation.manage`).
  - Input: from and to (calendar dates, at most 31 days apart, to ≤ today).
  - The provider's `fetchSettlements` is called outside any transaction.
  - A row is stored for this organisation only when its provider payment id belongs to one of
    the organisation's online payments, or its notes name this organisation. Other rows belong
    to other tenants on the shared test account. They are counted as `skipped` and never
    stored.
  - Stored rows are unique per (organisation, provider, settlement ref, provider payment id),
    so fetching again adds nothing.
  - **Automatic match:** a row whose payment is `succeeded` and whose gross equals the payment
    amount is matched. Its fee (fee + tax) posts once as a ledger transaction of the new type
    `provider_fee`: `provider_fees` +F and `cash_clearing` −F, with no resident.
  - Any other row is stored unmatched.
  - Audit: one `provider_settlement.synced` row with the counts (stored, matched, skipped).
- **Manual match** (`matchProviderSettlement`, `reconciliation.manage`: settlementId,
  paymentId).
  - Links an unmatched row to an online payment of the organisation. Doc 03's
    `matchSettlement` is renamed, because the glossary keeps "settlement" for checkout.
  - The gross must equal the payment amount, else `SETTLEMENT_AMOUNT_MISMATCH` **[added]**.
  - A row or payment already matched → `ALREADY_MATCHED`.
  - A `pending` or `failed` payment matched this way becomes `succeeded`. The settlement is
    provider confirmation, so this recovers a lost webhook (F8.3).
  - Posts the fee as above. Audit `provider_settlement.matched`.
- **Reconciliation page** (`/o/[orgSlug]/payments/reconciliation`, `ledger.view`; the fetch and
  match controls need `reconciliation.manage`). It shows one tile and one list for each
  "unmatched" kind (F9 AC), each paged 20 at a time, in the caller's property scope:
  1. online payments `succeeded` more than `SETTLEMENT_EXPECTED_DAYS` ago with no matched
     settlement;
  2. stored settlements with no payment;
  3. matched settlements whose net ≠ gross − fee − tax (gross and net reconciled, F9.3);
  4. provider events that recorded an error (`AMOUNT_MISMATCH`);
  5. payment claims waiting for review (with the Review dialog);
  6. advance credit per resident and property, including credit left in a property the
     resident has left;
  7. possible duplicates: two succeeded offline payments of the organisation with the same
     method and reference.
  - A tile's count always equals its list's row count.

### Screens (design system: `PageHeader`, `StatTile`, `EmptyState`, `tableClasses`, `ui/*`)
- **Payments** (`/o/[orgSlug]/payments`, a new nav section "Payments", `ledger.view`):
  - tiles: received this month, online pending, items to reconcile;
  - the payment list with filters for property, method, status, date range and resident
    search, 20 per page, newest first;
  - "Record payment" for `payment.record`.
- **Record payment** (`/payments/new`, and from the resident page). The resident search shows
  their open invoices with amounts due, and the allocation preview updates as the amount
  changes. It shows the advance credit that will remain, and the reference field for
  bank and UPI.
- **Payment** (`/payments/[paymentId]`):
  - status, method, amount, reference, receipt link, allocations with invoice links, advance
    credit;
  - provider details for online payments: provider order and payment ids, events with outcome,
    settlement with gross, fee, tax and net;
  - "Reverse" for `payment.reverse` (offline only).
- **Reconciliation** (`/payments/reconciliation`), as above.
- **Billing pages change little:** an invoice page lists its allocations, and its amount due
  and status are now real. The invoice list's status filter gains `partially_paid` and
  `paid`.
- **Resident page:** a "Payments" panel (payments, receipts, advance credit, "Record payment")
  and a "Statement" link.
- **Portal** (`/portal/payments`, a nav item "Payments"):
  - dues and credit at the top, with "Pay now" (choose invoices, optionally a smaller amount);
  - "I paid another way" (the claim form with the proof upload);
  - the payment history with status and receipt download;
  - "Statement".
  - `/portal/invoices` gains a "Pay" button on open invoices.
- **Forms and money** (as billing): rupees shown and paise sent, inline errors, buttons
  disabled while pending, an idempotency key per form, 320 px and keyboard paths,
  `formatPaise`.

### Audit (one row per write, in its transaction)
New `AUDIT_ACTIONS`:
- `payment.recorded`, `payment.claimed`, `payment.proof_reviewed`, `payment.started`;
- `payment.succeeded`, `payment.failed`, `payment.reversed`;
- `provider_settlement.synced`, `provider_settlement.matched`.

Provider-driven and job-driven rows use the system actor with the event or job id as the
correlation id. Allocations, credit application and release are part of the write that causes
them (no row of their own). Provider events that change nothing, and stored event rows, are
bookkeeping like jobs: not audited.

### Errors (deltas against doc 03 §3.3/§3.6)
- **New:**
  - `NOTHING_DUE` (409);
  - `PROVIDER_UNAVAILABLE` (503);
  - `ALREADY_REVERSED` (409);
  - `ALREADY_MATCHED` (409);
  - `SETTLEMENT_AMOUNT_MISMATCH` (409) **[added]**;
  - `TOO_MANY_CLAIMS` (409) **[added]**.
- **Now raised:** `HAS_PAYMENTS` (billing void).
- **Dropped:** `AMOUNT_INVALID` (it is `VALIDATION_FAILED` with a field error, as in billing).
- **Renamed:** `matchSettlement` → `matchProviderSettlement`.
- **New actions:** `submitPaymentClaim` ✱ (replaces the resident half of
  `recordOfflinePayment`) and `syncProviderSettlements`.
- **Webhook responses:** 200 `{"status":"applied"|"no_change"|"duplicate"|"ignored"}`,
  400, 401, 404 (unknown or unselected provider), 405.

## Acceptance criteria
- AC1: (F8.1 offline, tracer) A resident has a cycle invoice of 9,000.00. An accountant records
  a 9,000.00 cash payment. Then:
  - the payment is `succeeded` with receipt `RCT-000001` and a snapshot holding the shown
    fields;
  - one allocation of 9,000.00 exists, the invoice is `paid` and its `amountDue` is 0;
  - one ledger transaction of type `payment` posts `cash_clearing` +900000 and `receivable`
    −900000 and sums to zero;
  - one `payment.recorded` audit row is written, and the resident gets one in-app notice;
  - the invoice page lists the allocation.
- AC2: (F8 AC "a partial payment leaves the correct dues", F9.2) A resident has invoices of
  5,000 (due 1 Jan) and 9,000 (due 1 Feb).
  - A 7,000 payment allocates 5,000 to January (`paid`) and 2,000 to February
    (`partially_paid`, amount due 7,000). The resident's dues are 7,000.
  - With `invoiceIds = [February]` it allocates 7,000 to February first, and January stays
    `issued`.
  - Receipt numbers stay gap-free across payments.
- AC3: (F8.2 advance, [added] auto-apply)
  - A 20,000 payment against 9,000 due leaves 11,000 advance credit (dues −11,000).
  - The next cycle run's 9,000 invoice for that resident is issued `paid`, with an allocation
    from that payment in the issuing transaction. The credit becomes 2,000.
  - An ad-hoc invoice uses the credit the same way.
  - Credit received in property P1 is not applied to the resident's P2 invoice after a
    cross-property transfer, and it is listed on the reconciliation page.
- AC4: (validation, ADR-008)
  - `VALIDATION_FAILED` for: amount ≤ 0 or > 10^12, a future `receivedOn`, a missing
    reference for `bank_transfer` or `upi_offline`, a note over 500 characters, more than 20
    invoice ids, and a resident without a checked-in stay in the property;
  - another resident's invoice id, or a void invoice id → `NOT_FOUND`;
  - a retry with the same idempotency key, even with a different amount, returns the first
    payment, and the row counts of payments, allocations, ledger and audit are unchanged.
- AC5: (concurrency, invariant 4)
  - Five concurrent `recordOfflinePayment` calls for one resident on separate connections
    (amounts summing to more than the dues), and two concurrent payments plus one cycle-run
    chunk billing the same resident, leave:
    - Σ allocations per invoice ≤ its adjusted total;
    - Σ allocations per payment ≤ its amount;
    - statuses matching the allocations;
    - gap-free receipt numbers and balanced ledger transactions;
    - no deadlock.
- AC6: (invariants 2 and 4, database) As `app_rw` inside `withTenant`, bypassing the services:
  - updating a payment's amount, resident, property, method, receipt number or snapshot after
    it is set fails;
  - moving a status outside the state machine fails (for example `reversed` → `succeeded`, or
    `succeeded` → `pending`);
  - deleting a payment or an allocation, or un-releasing an allocation, fails;
  - a second payment with the same receipt number, or the same idempotency key, fails with a
    unique violation;
  - an allocation of 0 or less fails;
  - ledger rows stay append-only (billing's triggers).
- AC7: (billing seams)
  - Voiding an invoice with a live allocation → `HAS_PAYMENTS`, and nothing changes.
  - A −2,000 adjustment on a `paid` 9,000 invoice releases 2,000 of its allocation (newest
    first) as advance credit. That credit is applied at once to the resident's other open
    invoice in the property, and both statuses follow.
  - A transfer's stay credit on a paid invoice does the same.
  - A paid invoice gets no late fee.
  - `amountDue` = total + live adjustments − live allocations for every invoice the tests
    touch.
- AC8: (F8 AC "the receipt is downloadable", ADR-011)
  - `GET /api/receipts/:id/pdf?org=` as an accountant in scope, and as the payment's resident,
    → 302 to a presigned attachment `RCT-…pdf` whose bytes start with `%PDF`;
  - the first call stores once (two concurrent first calls store one object);
  - a reversed payment serves a different, REVERSED-marked PDF;
  - a pending or failed payment → 404;
  - every refusal gives the same 404 body: signed out, no `org`, another organisation, a
    property outside the scope, a warden, maintenance, another resident, an unknown id.
- AC9: (F9.3 reversal)
  - Reversing a succeeded cash payment with a reason:
    - sets `reversed` with who, when and why;
    - posts exactly one reversing ledger transaction;
    - releases every live allocation, and the invoices return to their earlier status and
      amount due (including credit applied to a later invoice);
    - writes one `payment.reversed` row and one resident notice.
  - A second reversal → `ALREADY_REVERSED`. An online payment → `INVALID_TRANSITION`. A
    missing reason → `VALIDATION_FAILED`.
  - The resident's dues equal their dues before the payment.
- AC10: (F9.1 statement, F9 AC "historical revisions are visible")
  - For a resident with a deposit invoice, a cycle invoice, an adjustment, a late fee, a void,
    a payment, a reversal and an advance:
    - the statement lists one row per ledger transaction, oldest first, each with its source
      label and link;
    - the running dues end at Σ `receivable`;
    - deposit held equals −Σ `deposit_liability` and is not part of dues;
    - the void and reversal rows link to the rows they undo, which are unchanged.
  - Paging keeps the running balance correct across pages.
  - The resident sees the same rows on the portal and gets `NOT_FOUND` for another resident's
    statement. A staff member outside the property scope gets `NOT_FOUND`.
- AC11: (ADR-009 contract) One contract suite runs against `simulated` and against `razorpay`
  with recorded fixtures and an injected `fetch` (no network):
  - `createCheckout` returns an order id and a URL, carrying the organisation id, payment id,
    amount and expiry;
  - `verifyWebhook` accepts a correctly signed body, and rejects one tampered byte, a wrong
    secret and a missing header, in constant time;
  - `parseEvent` maps each provider's success, failure, refund and unknown events to the
    normalised kinds with the right ids and amounts;
  - `fetchSettlements` returns normalised rows (gross, fee, tax, net, settled on, provider
    payment id, notes).
- AC12: (F8.1 start online)
  - A resident with two open invoices starts an online payment:
    - one `pending` online payment holds the amount due and the requested invoice ids;
    - the expiry job is enqueued;
    - `payment.started` is audited;
    - the checkout URL is returned.
  - The provider is called outside the transaction (an adapter that checks there is no open
    transaction on its connection).
  - A partial amount below ₹1 or above the amount due → `VALIDATION_FAILED`.
  - Nothing due → `NOTHING_DUE`.
  - A provider error → the payment is `failed` (`PROVIDER_UNAVAILABLE`) and the action
    answers `PROVIDER_UNAVAILABLE`.
  - Starting again:
    - with the same key returns the same payment;
    - with a new key supersedes the old one (`failed`, `SUPERSEDED`), so only one stays
      `pending`.
  - A staff member calling it → `FORBIDDEN`.
- AC13: (F8.3 success, over HTTP) The resident completes the simulated checkout with "Pay".
  - A signed event reaches the webhook handler. The payment becomes `succeeded` and is
    allocated to the requested invoices first. It gets a receipt and a ledger transaction, a
    system-actor `payment.succeeded` row and a resident notice.
  - The 303 lands on the return page, which shows "Paid".
  - Opening the return page (or the checkout URL with any query string) for a `pending`
    payment changes nothing (F8.3: no client-side success).
  - "Fail" leaves the payment `failed`, with a `payment.failed` row.
- AC14: (F8 AC "duplicate callbacks create one payment", ADR-008)
  - "Pay and send twice", the same signed event posted to the route twice, and five
    concurrent posts of the same event on separate connections each leave:
    - one `payment_events` row;
    - one `succeeded` payment;
    - one receipt number, one ledger transaction and one audit row;
    - the later calls answer `duplicate`.
  - Two *different* events that both confirm one payment (Razorpay's `payment_link.paid`
    after a success already applied) give `no_change`, with nothing posted twice.
- AC15: (F8.3, N11 webhook refusals)
  - A bad or missing signature → 401, with nothing stored and a log line without the body.
  - A valid signature on a malformed body → 400. A body over 64 KB → 400.
  - An unknown provider, or one that isn't selected → 404. `GET` → 405.
  - A valid event naming an unknown organisation, or a payment id of another organisation →
    200 `ignored`, nothing stored in either organisation.
  - A success event whose amount differs from the payment → the payment stays `pending`, and
    the event is stored with `AMOUNT_MISMATCH`.
  - A success after `failed` (expired or superseded) → `succeeded` (late capture).
  - A reversal event on a succeeded online payment → `reversed`, as in AC9.
  - A stored event holds no raw payload: no email, phone or card field appears in any
    column.
- AC16: (expiry, fake clock)
  - A `pending` online payment is still `pending` one millisecond before `expires_at` plus
    5 minutes.
  - At that instant the job marks it `failed` (`EXPIRED`), with a system-actor row.
  - A succeeded payment's expiry job changes nothing.
  - The simulated checkout of an expired payment refuses to pay.
- AC17: (Razorpay test mode, ADR-009)
  - The environment fails at boot when `PAYMENT_PROVIDER=razorpay` and `RAZORPAY_KEY_ID`,
    `RAZORPAY_KEY_SECRET` or `PAYMENT_WEBHOOK_SECRET` is missing, or when the key id doesn't
    start with `rzp_test_`.
  - In production, an unset `PAYMENT_WEBHOOK_SECRET` fails at boot whatever the provider.
  - The Payment Link request (checked through the injected `fetch`) carries:
    - amount in paise and currency `INR`;
    - `notes.org_id` and `notes.payment_id`;
    - `expire_by` and the `callback_url`;
    - and no customer email or phone.
  - Recorded fixtures for `payment_link.paid`, `payment_link.expired`, `payment.failed`,
    `refund.processed` and an unrelated event drive the state machine as in AC13–AC15.
  - `pnpm sandbox:razorpay` exists and is not part of `verify.sh`.
- AC18: (F8.2 proof review)
  - A resident uploads a PNG proof and submits a claim. The claim is a `pending` payment with
    `proof_status = pending`, no receipt and no ledger posting, and `payment.claimed` is
    audited.
  - A fourth pending claim (with the limit at 3) → `TOO_MANY_CLAIMS`.
  - An accountant accepts it: `succeeded`, allocation, receipt, ledger, `payment.proof_reviewed`
    and a notice.
  - Another claim is rejected with a note: `failed`, `proof_status = rejected`, a notice with
    the note, and no ledger.
  - A rejection without a note → `VALIDATION_FAILED`. A second review → `INVALID_TRANSITION`.
  - The proof route serves the file to the accountant (audited `document.viewed`) and to the
    resident. It gives the same 404 to another resident, a warden, a support operator under a
    grant, and another organisation.
  - A claim retried with the same key returns the first one.
- AC19: (F9.2, F9.3 fetch and automatic match, fake adapter)
  - Fetching a range returns rows for two of the organisation's succeeded online payments, one
    row naming another organisation, and one row naming this organisation with an unknown
    payment. Then:
    - two matched rows are stored;
    - two `provider_fee` ledger transactions post (`provider_fees` +fee+tax, `cash_clearing`
      −fee−tax);
    - one unmatched row is stored and one row is skipped;
    - one `provider_settlement.synced` row holds the counts.
  - Fetching again stores and posts nothing new.
  - A range over 31 days, or ending after today → `VALIDATION_FAILED`.
  - A provider error → `PROVIDER_UNAVAILABLE`, with nothing stored.
- AC20: (manual match, lost webhook)
  - An unmatched row for a `pending` online payment (its webhook was lost) is matched by the
    accountant. The payment becomes `succeeded` with allocation, receipt and ledger, the fee
    posts, and `provider_settlement.matched` is audited.
  - Matching again → `ALREADY_MATCHED`. A gross different from the payment amount →
    `SETTLEMENT_AMOUNT_MISMATCH`. An offline payment → `INVALID_TRANSITION`.
- AC21: (F9 AC "unmatched money is flagged", fake clock) With one example of each of the seven
  kinds, the reconciliation page:
  - lists each item under its kind and nothing else, with tile count = list rows;
  - lists a succeeded online payment only after `SETTLEMENT_EXPECTED_DAYS` without a
    settlement;
  - respects the property scope: an accountant scoped to P1 sees none of P2's items.
- AC22: (F9 AC "the ledger agrees with invoices and receipts", invariants 2, 4 and 5) A test
  helper `assertPaymentInvariants(orgId)` holds after every test in this feature and after a
  scripted month (run, payments, partial, advance, adjustment, credit, void, reversal, online
  success, duplicate event, claim, settlement):
  - per resident, Σ `receivable` = Σ adjusted totals of non-void invoices − Σ succeeded payments
    (a reversed payment counts as received and reversed);
  - Σ live allocations per invoice ≤ its adjusted total, and per payment ≤ its amount;
  - every invoice status matches its allocations;
  - `deposit_liability` per resident ≤ 0;
  - every ledger transaction sums to zero;
  - every succeeded or reversed payment has exactly one receipt number, and pending or failed
    ones none.
- AC23: (permission matrix, doc 03 §3.5) Every role × every new action:
  - owner, admin and accountant record payments and review claims;
  - owner and accountant reverse, fetch and match; an admin → `FORBIDDEN`;
  - warden and maintenance → `FORBIDDEN` on every action and 403 on every Payments page, with
    no nav section;
  - a resident may start online payments and submit claims for themselves only. On every
    staff action a resident gets `FORBIDDEN` or `NOT_FOUND`;
  - a scope miss → `NOT_FOUND`;
  - nothing is written on any refusal.
- AC24: (read-only and closed organisations, F17.3)
  - A read-only or closed organisation gets `ORG_READ_ONLY` on every payment write by staff
    and residents (record, start, claim, review, reverse, fetch, match), and nothing changes.
  - Lists, statement, receipt and proof downloads still work.
  - A verified webhook for a payment started before the organisation turned read-only is
    still applied (the provider has taken the money), and so is the expiry job.
- AC25: (invariants 5 and 6; isolation and audit)
  - Every new action with another organisation's ids → `NOT_FOUND`, and nothing changes.
  - Every new table (`payments`, `payment_allocations`, `receipt_sequences`, `payment_events`,
    `provider_settlements`) has RLS enabled and forced.
  - Each write writes exactly one complete audit row (actor or system, role, entity, property,
    reason where required).
  - The cross-tenant sweep (`isolation-and-audit.test.ts`) lists every new action and audit
    case.
- AC26: (ADR-024 export registry)
  - Every new table and column is classified in `src/server/payments/export.ts` (or excluded
    with a reason), and `tests/db/export-registry.test.ts` passes.
  - An organisation export contains `payments.csv`, `payment_allocations.csv`,
    `payment_events.csv` and `provider_settlements.csv` without idempotency keys or storage
    keys.
  - Purge keeps the financial rows (`retain`, statutory), and the proof files go with the
    documents.
- AC27: (demo, ADR-017)
  - After `pnpm db:seed-demo`, DEMO-1 has:
    - a cash payment in full, a partial UPI payment and an advance that a later invoice used;
    - a succeeded simulated online payment with a matched settlement and fee;
    - one reversed payment, one pending claim from the demo resident with a proof image, and
      one unmatched settlement row.
  - The demo resident can pay a remaining invoice through the simulated checkout and download
    the receipt.
  - Seeding twice changes nothing, and `assertPaymentInvariants` holds.
- AC28: (F15, own records) A resident's `/portal/payments`:
  - shows their dues, credit and deposit held;
  - lists only their own payments (amount, method, status, receipt number, date) with receipt
    downloads;
  - shows a pending claim's status and a rejection note;
  - `/portal/invoices` shows "Pay" only on open invoices;
  - another resident's payment id → `NOT_FOUND`;
  - no other resident's name appears in any snapshot they can read.

## Edge cases and failure modes
- **Double click or retry:**
  - record, start and claim carry idempotency keys;
  - a second review → `INVALID_TRANSITION`, a second reversal → `ALREADY_REVERSED`, a second
    match → `ALREADY_MATCHED`;
  - a fetch is idempotent by its natural key.
- **Duplicate and out-of-order webhooks:**
  - each event is unique per (organisation, provider, event id);
  - the payment row lock and the state machine make a second confirming event a `no_change`;
  - a failure that arrives after a success is `no_change` (success is terminal except for
    reversal).
- **Lost webhook:** the payment fails at expiry, then a settlement row shows the money arrived.
  Matching recovers it (AC20). It is also a late capture if the webhook comes back.
- **Payment of an invoice paid meanwhile:** an online success allocates to whatever is still
  open (the requested invoices first). The rest is advance credit, never an error.
- **Provider down:** `PROVIDER_UNAVAILABLE`, and the page offers the offline route. Webhooks
  still apply when they come.
- **Abandoned checkouts:** the expiry job fails them. The resident can start again.
- **Read-only organisation:** money already taken is still recorded (AC24). New payments
  wait until renewal.
- **Purged organisation:** webhooks are `ignored` and logged. Settlement rows naming it are
  skipped.
- **Credit across properties:** it stays in its property and is flagged (D7). Feature 7
  offsets or refunds it at checkout.
- **Reversal after the credit was spent:** every allocation is released and re-evaluated, so
  later invoices become unpaid again. Dues stay exact.
- **Rounding:** none. Allocations are whole paise of whole-paise amounts. Fees come from the
  provider in paise.
- **Large amounts:** capped at 10^12 paise, like billing.
- **Shared test account:** settlement rows of other tenants are never stored (D12).
- **Time zones:** `receivedOn` and `paidOn` are property dates (`propertyDate`). Expiry and
  "settlement expected" are instants. Tests use the fake clock.
- **Concurrency with the cycle run:** the shared lock order (resident → invoices → payments →
  sequence) gives no deadlock. Credit is applied inside the run's chunk.
- **Another organisation's or property's ids:** `NOT_FOUND`, never `FORBIDDEN`.

## Non-functional
- **Speed** (doc 10 §10.1):
  - each payment action is one short transaction, p95 under 300 ms server time, not counting
    the provider call;
  - the webhook answers in under 500 ms p95;
  - credit application adds one grouped query per run chunk (the chunk's residents with
    credit), never a query per resident;
  - lists use `payments(org_id, resident_id, received_on DESC, id)`, `payments(org_id,
    property_id, received_on DESC, id)` and `payments(org_id, status, created_at) WHERE
    method = 'online'`.
- **Limits** (env, `src/server/env.ts`):
  - `PAYMENT_PROVIDER`, `PAYMENT_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`;
  - `ONLINE_PAYMENT_EXPIRY_MINUTES`, `PAYMENT_CLAIMS_MAX_PENDING`,
    `SETTLEMENT_EXPECTED_DAYS`;
  - `PAGE_SIZE` for lists.
- **Integrity** (invariants 2, 4, 5, 6 and 7 in Postgres):
  - payment immutability and a state-machine trigger;
  - allocations are never deleted and are released once;
  - unique receipt number, idempotency key, provider payment id and event id;
  - ledger triggers (billing's).
  - The test helper `assertPaymentInvariants` extends billing's `assertBillingInvariants`.
- **Security** (N11):
  - no card, bank account or payer contact is stored or logged;
  - webhook HMAC is checked in constant time on the raw body;
  - provider secrets come only from env and are never logged;
  - live keys are refused at boot.
- **Accessibility:** 320 px, keyboard, labelled fields, errors next to their field, and the
  return page's status announced (`aria-live`).
- **Logs and observability** (N12):
  - webhook outcomes log provider, event id, organisation id, payment id, outcome and request
    id, never the body;
  - a refused signature logs at `warn`;
  - the reconciliation counts are the mismatch signal.
- **Dependencies:** none new. Razorpay goes through `fetch`, and the PDF uses
  `@react-pdf/renderer` (already installed).

## Decisions taken (coordinator to confirm)
| # | Question | Decision (recommended default) | Reason |
|---|---|---|---|
| D1 | Spec split into parts? | One spec, six tickets | Reconciliation and proof review are small once payments exist, and the PRD AC needs all of them |
| D2 | Does a staff-recorded offline payment need review? | No: `succeeded` at once; only resident claims are reviewed | Staff record money in hand; "proof review" targets resident-reported transfers |
| D3 | Who may start an online payment? | The resident only; staff get `FORBIDDEN` | Staff starting a resident's checkout adds a payment-link flow nobody asked for; staff use offline |
| D4 | Allocation order | Picked invoices first, then oldest due date, then number; adjustments never allocated to | Glossary "oldest due first"; doc 04 offline flow |
| D5 | Advance credit | Applied automatically when the resident's next invoice in the property is issued and when credit is released **[added]** | Residents who prepay expect the next invoice to show paid; dues stay exact either way |
| D6 | A credit or adjustment that lowers a paid invoice | Release the excess allocation (newest first) to credit and reapply it at once **[added]** | Keeps "Σ allocations ≤ total" without refusing system credits |
| D7 | Credit across properties | Never; listed on the reconciliation page; feature 7 resolves it at checkout | A payment belongs to the property that received it (cash per property, scope) |
| D8 | Online advance payments | Not offered; online pays selected dues (or part of them) | No custody or refund path for online money in Phase 1 (N11) |
| D9 | Maker-checker on reversals | No; `payment.reverse` (owner, accountant), a reason and audit | No money leaves; the original stays; A6 covers refunds and adjustments, and refunds are feature 7 |
| D10 | Voiding a paid invoice | Still `HAS_PAYMENTS` (billing's contract); reverse or adjust first | Silent unallocation on void would hide money movements |
| D11 | Razorpay integration style | Payment Links (hosted, redirect), plain `fetch`, no SDK | No `checkout.js` means no CSP change; no new dependency; the same redirect shape as the simulated checkout |
| D12 | Webhook tenant routing and event storage | `payment_events` is a tenant table (forced RLS); the organisation comes from the verified notes; unknown → 200 `ignored`, not stored; no raw payload stored | ADR-005 (no global table with `org_id`), ADR-023 precedent; Razorpay payloads carry payer PII |
| D13 | How settlements arrive | `syncProviderSettlements` by hand over ≤ 31 days through the adapter; no CSV upload, no schedule | No parser or upload flow; testable with a fake adapter; a schedule can come later (debt) |
| D14 | Settlements on the shared test account | Store only rows that match this organisation's payments or name it in notes | One platform test account serves every tenant (ADR-009) |
| D15 | Abandoned online payments | Expiry job at `expires_at` + 5 min → `failed`; a later verified success still records (late capture) | Pending rows would otherwise pile up; the provider's confirmation always wins (F8.3) |
| D16 | One live online payment per resident | Yes; a new start supersedes the old one | Avoids two open checkouts paying the same dues twice |
| D17 | Claims limit | `PAYMENT_CLAIMS_MAX_PENDING` = 3 | Bounds review spam from one account |
| D18 | Provider fee posting | At settlement match, ledger type `provider_fee` **[added]**: `provider_fees` +F / `cash_clearing` −F | Doc 04 posting table; a separate type keeps reports simple |
| D19 | Notifications | In-app only (communications part 1 `notify`, essential kind `payment`); email waits for communications part 2 | Outbox email for payments belongs with reminders |
| D20 | Proof file access | `ledger.view` staff in scope and the resident; never support; staff downloads audited | Proofs show bank details, like ID proofs |
| D21 | Error codes | Drop `AMOUNT_INVALID` for `VALIDATION_FAILED`; add `SETTLEMENT_AMOUNT_MISMATCH`, `TOO_MANY_CLAIMS`; rename `matchSettlement` | Matches billing's validation style and the glossary |
| D22 | Reserved slots | Migrations 0049–0056; debt TD110–TD119 / KD110–KD119; doc 01 A110–A119; ADR-025 | Next free after subscriptions part 2 (0048, A105, TD103) |
| D23 | `PAYMENT_WEBHOOK_SECRET` outside production | Optional (≥ 32 characters when set); unset → the simulated provider signs with a random per-process secret, and `razorpay` can't be selected | Development and CI work without configuration; production fails fast |

**ADR-025 (proposed): Payment provider details: Payment Links, tenant event log, settlement
matching (refines ADR-009)**
- **Status:** Proposed (payments-and-ledger planner; the coordinator numbers and moves it).
- **Derived from:** ADR-009, ADR-005, ADR-023, ADR-008; doc 04 §4.2.6, §4.5; N11; spec
  payments-and-ledger D11–D16.
- **Context:** ADR-009 fixed the adapter (`createOrder`, `verifyWebhook`, `parseEvent`), the two
  back-ends and tenant routing by order notes. Building it raised four questions:
  - Doc 04 sketches `payment_events` with an optional `org_id`, which a forced-RLS catalogue
    can't hold.
  - Razorpay's Orders API needs `checkout.js` from Razorpay's CDN, which the CSP
    (`script-src`, `form-action 'self'`) refuses.
  - Settlements come from one platform test account shared by every tenant.
  - Abandoned checkouts would stay `pending` for ever.
- **Decision:**
  - The adapter is `createCheckout`, `verifyWebhook`, `parseEvent` and `fetchSettlements`.
    Razorpay uses Payment Links, a hosted page reached by a client-side navigation, so the CSP
    doesn't change. It is called with `fetch` and Basic auth, with no SDK.
  - `payment_events` is a tenant table (`org_id NOT NULL`, forced RLS), unique per
    (organisation, provider, event id). The handler verifies the HMAC first, reads the
    organisation and payment from the signed notes, and only then enters `withTenant`.
    Unknown targets answer 200 `ignored` and are logged, not stored. Rows keep parsed fields
    and a body hash, never the raw payload.
  - Provider calls never run inside a database transaction. Start is write `pending` →
    call → store the checkout.
  - A payment is `succeeded` only from a verified event or a matched provider settlement. A
    verified success after `failed` is recorded (late capture).
  - Provider settlements are fetched by hand. Only rows tied to this organisation's payments,
    or naming it, are stored. A match posts the fee as a `provider_fee` ledger transaction.
- **Alternatives:**
  - Orders + `checkout.js`: a CSP exception for a third-party script.
  - A global `payment_events`: breaks ADR-005's catalogue rule.
  - Storing raw payloads: payer PII.
  - CSV settlement upload: a parser and an upload flow for the same data.
  - Polling the provider for status: extra calls, and still not a confirmation the webhook
    lacks.
- **Consequences:**
  - A webhook costs one tenant transaction.
  - Live mode stays a credentials change (TD9).
  - A per-organisation merchant account later needs a credentials lookup, but no schema
    change.
  - Doc 04 §4.2.6 changes: `payment_events` gains `org_id NOT NULL`, `outcome` and
    `body_sha256` and loses `payload`; `provider_settlements` gains `tax_paise` and `notes_org`;
    `payments` gains `expires_at`, `requested_invoice_ids`, `failure_code`, the reversal
    fields and the snapshot.

**Register** (doc 01 §1.6, ticket 06 writes them):
- **A110**: advance credit applied automatically when an invoice is issued, within the
  property.
- **A111**: over-allocation release when a credit or adjustment lowers a paid invoice.
- **A112**: payment claims with proof review, and the pending-claim limit.
- **A113**: one live online payment per resident; supersede; expiry job; late capture.
- **A114**: the simulated checkout (refines A4), with Pay, Fail and Pay and send twice.
- **A115**: no raw webhook payload is stored; unknown targets are ignored.
- **A116**: provider settlements fetched by hand and matched (automatically or manually); a
  manual match confirms a lost-webhook payment.
- **A117**: the seven reconciliation lists.
- **A118**: gap-free receipt numbers `RCT-000001`, and receipt PDF storage like invoices.
- **A119**: in-app payment notices to the resident.

## Decisions
- ADR-025 (proposed, above) refines ADR-009. The coordinator numbers it into
  `docs/decisions/08-decisions.md`.
- **No new permission:** the existing matrix covers every action.
- **Seams used:**
  - billing's `amountDue`, `allocatedPaise`, issue path (credit application) and adjust,
    credit and late-fee paths (release);
  - the ledger's `postTransaction` and `reverseTransaction`;
  - the job runner (`enqueue`, `registerJob`);
  - `FileStorage.putObject`;
  - communications' `notify`;
  - the documents table (`owner_type = 'payment'`).
- **Seams offered to later features:**
  - `recordPaymentInTx` (feature 12 historical payments);
  - advance credit per resident and property (feature 7 dues offset and refund);
  - `amountDue` with payments (communications part 2 reminders, feature 9 portal home,
    feature 10 reports).
