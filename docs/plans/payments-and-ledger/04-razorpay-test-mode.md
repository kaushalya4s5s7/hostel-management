---
type: ticket
id: payments-and-ledger-04
feature: payments-and-ledger
status: ready-for-agent
spec: docs/specs/payments-and-ledger.md
depends_on: [payments-and-ledger-03]
acs: [AC11, AC17]
---

# 04 Razorpay test-mode provider (F8.1, ADR-009)

Behaviour you can observe: with `PAYMENT_PROVIDER=razorpay` and test keys, "Pay now" opens a
Razorpay test Payment Link. Its webhook (`payment_link.paid`) marks the payment succeeded
through the same handler. A live key (`rzp_live_…`) stops the app at boot. CI never calls
Razorpay.

## Steps
- **Env** (append to the `// payments` block):
  - `RAZORPAY_KEY_ID`, which must start with `rzp_test_`;
  - `RAZORPAY_KEY_SECRET`;
  - both, and `PAYMENT_WEBHOOK_SECRET`, are required when `PAYMENT_PROVIDER=razorpay`;
  - a Zod `superRefine` with one message per missing key;
  - tests in `src/server/env-payments.test.ts` (new file, so `env.test.ts` stays the
    coordinator's).
- **Adapter** `src/server/adapters/payments/razorpay.ts` (plain `fetch`, injectable):
  - `createCheckout` → `POST https://api.razorpay.com/v1/payment_links` with Basic auth:
    - `amount`, `currency: "INR"`, `description`, `reference_id = paymentId`, and
      `expire_by` (seconds);
    - `callback_url = BETTER_AUTH_URL + /portal/payments/<id>`, `callback_method: "get"`;
    - `notes: {org_id, payment_id}`;
    - no `customer` and no `notify`. Razorpay must not email or SMS the resident from the
      platform account;
    - it returns `short_url` and the link id;
  - `verifyWebhook`: HMAC-SHA256 hex of the raw body with `PAYMENT_WEBHOOK_SECRET` against
    `X-Razorpay-Signature`, with `timingSafeEqual` on equal-length buffers;
  - `parseEvent`:
    - the event id comes from `X-Razorpay-Event-Id`;
    - `payment_link.paid` → succeeded (amount and payment id from the payment entity, notes
      from the link);
    - `payment_link.expired` and `payment_link.cancelled` → failed;
    - `payment.failed` → failed only when the payment's notes carry the organisation and
      payment ids, otherwise `ignored`;
    - `refund.processed` and `payment.dispute.lost` → reversed;
    - everything else → `ignored`;
    - the fee comes from `payment.fee` (it includes tax);
  - `fetchSettlements` → `GET /v1/settlements/recon/combined?year&month&day` for each day
    in the range. It maps `entity_id`, `amount`, `fee`, `tax`, `settlement_id`, `settled_at`
    and `notes` (paging with `count`/`skip`).
- **Fixtures** `tests/fixtures/razorpay/*.json`:
  - recorded event bodies, with names, emails and phones replaced by placeholders;
  - signed in the test with a test secret.
  - Write down where each came from (Razorpay docs, or the sandbox script's capture).
- **Contract:** add `razorpay` to the `describe.each` of
  `tests/db/payments-provider-contract.test.ts` (AC11). Run the AC13–AC15 state-machine cases
  with the Razorpay fixtures (AC17).
- **Sandbox script:**
  - `scripts/sandbox-razorpay.ts` and `package.json` `"sandbox:razorpay"`. It creates a test
    link for ₹1 and prints the URL, then prints the settlements for a given day;
  - it needs the real test keys from the environment;
  - it is not called by `verify.sh` and is not a Vitest file.

## Notes
- **No SDK:** no `razorpay` npm package, and no `checkout.js`. If a field name differs from
  the fixtures, the fixtures win: record a real body with the sandbox script, scrub it and
  commit it.
- **Personal data:** the adapter must not copy `email`, `contact`, `vpa`, `card` or `bank`
  fields into anything it returns. AC15 checks no such value reaches `payment_events`.
- **Deploy (for the coordinator's report):**
  - Razorpay dashboard (test mode) → webhook `https://<host>/api/webhooks/payments/razorpay`,
    events `payment_link.*`, `payment.failed`, `refund.processed` and `payment.dispute.lost`,
    secret = `PAYMENT_WEBHOOK_SECRET`;
  - the keys go in Secrets Manager.
  - The live demo can stay on `simulated`.
- **Shared files touched:** `src/server/env.ts`, `package.json` (one script).
