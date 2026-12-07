---
type: ticket
id: payments-and-ledger-03
feature: payments-and-ledger
status: ready-for-agent
spec: docs/specs/payments-and-ledger.md
depends_on: [payments-and-ledger-01]
acs: [AC11, AC12, AC13, AC14, AC15, AC16]
---

# 03 Online payments: adapter, simulated checkout, signed webhooks, expiry (F8.1, F8.3)

Behaviour you can observe: a resident presses "Pay now" in the portal and lands on the
simulated checkout. They press Pay and come back to a page that says "Paid", with a receipt.
Pressing "Pay and send twice" still gives one payment. A forged webhook is refused with 401.

## Steps
- **Env** (append in a `// payments` block):
  - `PAYMENT_PROVIDER` (`simulated` | `razorpay`, default `simulated`);
  - `PAYMENT_WEBHOOK_SECRET` (optional, ≥ 32 characters; required when `APP_ENV=production`);
  - `ONLINE_PAYMENT_EXPIRY_MINUTES` (30, 15–1440).
  - Razorpay's keys come in ticket 04. Hand `.env.example` and the `env.test.ts` defaults to
    the coordinator.
- **Schema** (migrations **0051** generated `payment_events`, **0052** custom RLS):
  - `payment_events(id, org_id NOT NULL, provider, event_id, kind, payment_id?,
    provider_payment_id?, amount_paise?, body_sha256, outcome
    applied|no_change|duplicate|error, error_code?, received_at)`;
  - unique `(org_id, provider, event_id)`; forced RLS; no UPDATE or DELETE for `app_rw`;
  - no payload column.
- **Adapter** `src/server/adapters/payments/`:
  - `types.ts`: the `PaymentProvider` interface and normalised event and settlement types;
  - `simulated.ts`: `createCheckout` returns `/simulated-checkout/<paymentId>` and order id
    `sim_order_<paymentId>`; HMAC-SHA256 over the raw body with the `X-Simulated-Signature`
    header; `parseEvent`; `fetchSettlements` derived from the organisation's succeeded
    simulated payments (settled 2 days after success, fee 2 % half up, ref
    `SIMSET-<date>`), read through a function the caller passes in;
  - `index.ts`: `getPaymentProvider()` by env, and an injectable override for tests;
  - `tests/support/payments-provider.ts`: a fake provider (scripted results, a "no open
    transaction" check, a failure switch).
- **Service** `src/server/payments/online.ts`:
  - `startOnlinePayment` (tx1 → provider call → tx2, as the spec says; supersede; idempotency;
    `NOTHING_DUE`, `PROVIDER_UNAVAILABLE`). Append the error codes `NOTHING_DUE` (409) and
    `PROVIDER_UNAVAILABLE` (503);
  - `applyProviderEvent(tx, event)`: the state machine table. Success reuses ticket 01's
    allocation, receipt and ledger code (requested invoices first). Audit
    `payment.succeeded` / `payment.failed` / `payment.reversed` with the system actor and the
    event id as correlation id;
  - `handleWebhook(provider, rawBody, headers)`:
    1. size check;
    2. `verifyWebhook`;
    3. `parseEvent`;
    4. organisation lookup in the global `organizations` table (exists, not purged);
    5. `withTenant` with a system scope;
    6. insert the event `ON CONFLICT DO NOTHING` → `duplicate`;
    7. lock the payment, apply, store the outcome.
  - It returns `{status}`, and the route and the simulated checkout both call it.
- **Job** `payments.expire_online`: registered in `src/server/jobs/handlers.ts`; enqueued by
  start with `run_after = expires_at + 5 min`, dedup `payment_expire:<id>`.
- **Routes and pages:**
  - `POST /api/webhooks/payments/[provider]/route.ts`: Node runtime; read the raw body with
    `request.arrayBuffer()`; 200/400/401/404/405; check that `proxy.ts` lets it through
    without a session (it matches every path: read it);
  - `/simulated-checkout/[paymentId]` page and `POST
    /api/simulated-provider/checkout/[orderId]` (session = the payer; 404 unless
    `PAYMENT_PROVIDER=simulated`; outcomes `pay`, `fail`, `pay_twice`) → `handleWebhook` in
    process → 303 to `/portal/payments/[paymentId]`;
  - the portal: "Pay now" on `/portal/payments` and "Pay" on `/portal/invoices`, then the
    client `window.location.assign(checkoutUrl)`; the return page refreshes while `pending`
    (`aria-live`).
- **Audit:** append `payment.started`, `payment.succeeded`, `payment.failed`.
- **Tests:**
  - `tests/db/payments-provider-contract.test.ts` (AC11): written as a `describe.each` over
    providers, so ticket 04 adds `razorpay` as one more entry;
  - `tests/db/payments-online.test.ts` (AC12, AC13, AC16): fake clock for expiry; the page
    check calls the return page's loader;
  - `tests/db/payments-webhook.test.ts` (AC14, AC15): calls the route's `POST` with
    `Request`s, plus five concurrent duplicate posts on separate connections and the late
    capture.

## Notes
- **Read first:** `node_modules/next/dist/docs/` on route handlers (raw body, runtime,
  dynamic params as promises in Next 16) and the jobs module (`src/server/jobs`, ADR-023).
- **CSP:** don't add Razorpay or any origin. The client navigates; no form posts to another
  origin (`form-action 'self'`).
- **Logging:** never log the body or headers other than the provider name and event id.
- **Shared files touched:** `src/server/env.ts`, `src/server/errors.ts`,
  `src/server/audit/actions.ts`, `src/server/jobs/handlers.ts`, `src/server/db/schema.ts`,
  `drizzle/` 0051–0052, `tests/db/migrations.test.ts`, portal invoice pages (one button).
- ADR-009, ADR-025 (proposed), ADR-005 (webhook tenant routing).
