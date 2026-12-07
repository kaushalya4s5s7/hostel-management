---
type: ticket
id: payments-and-ledger-06
feature: payments-and-ledger
status: ready-for-agent
spec: docs/specs/payments-and-ledger.md
depends_on: [payments-and-ledger-04, payments-and-ledger-05]
acs: [AC22, AC23, AC24, AC25, AC26, AC27]
---

# 06 Ledger invariants, permission matrix, read-only, isolation sweep, export registry, demo, docs

## Steps
- **Invariants** (AC22):
  - finish `assertPaymentInvariants` (every rule in AC22);
  - `tests/db/payments-month.test.ts` scripts the spec's month through the real services, the
    fake provider and the fake clock, and asserts the invariants after each step.
- **Permissions** (AC23): `tests/db/payments-permissions.test.ts`, every role × every action:
  - record, start, claim, review, reverse, fetch and match, plus every Payments page's
    `forbidden()` guard (a source scan like `billing-reads`) and the nav section;
  - nothing written on any refusal.
- **Read-only and closed** (AC24):
  - append the payment writes to `tests/db/read-only.test.ts`, with the new tables in its row
    counts;
  - a webhook and the expiry job for a payment started before the switch still apply.
- **Isolation and audit** (AC25):
  - append the new actions, audit cases and the five tables to
    `tests/db/isolation-and-audit.test.ts`;
  - foreign ids in every action and route (receipt, proof, statement) → 404;
  - the webhook's cross-organisation case (a payment id of organisation B in an event signed
    for organisation A) → `ignored`.
- **Export registry** (AC26):
  - `src/server/payments/export.ts`:
    - `payments`: omit `idempotency_key` and `checkout_url`; personal `reference`, `note`,
      `review_note`, `snapshot`; purge `retain` (statutory financial record; the free text
      joins KD102's limit);
    - `payment_allocations`: retain;
    - `payment_events`: retain (no personal data, no payload);
    - `provider_settlements`: retain;
  - `PAYMENTS_EXPORT_EXCLUDED`: `receipt_sequences` (a counter);
  - one line at the end of `EXPORT_REGISTRY` and one in `EXPORT_EXCLUDED`;
  - `tests/db/export-registry.test.ts` passes, and an org-export test sees the four CSVs.
- **Demo** (AC27):
  - `seedDemoPayments` in `src/server/payments/demo.ts`, called from `scripts/seed-demo.ts`
    after `seedDemoBilling`, with the system actor and fixed idempotency keys;
  - it uses the real services and the simulated provider in process: a cash payment in full,
    a partial UPI payment, an advance used by this month's invoice, one simulated online
    success and a settlement fetch, one reversal, one pending claim with a small PNG proof
    from `public/` or a generated one, and one unmatched settlement row through the fake
    adapter path;
  - `tests/db/demo-payments.test.ts`: seeding twice changes nothing, and the invariants hold.
- **Docs:**
  - `ARCHITECTURE.md` rows: `src/server/payments`, `src/server/adapters/payments`, the
    Payments pages, the portal Payments page, the receipt, proof, webhook and
    simulated-checkout routes, and `scripts/sandbox-razorpay.ts`. "Where do I change…" rows
    for a new payment method and a new provider;
  - `README.md`: features, the demo section (pay as the demo resident), and the config table
    (the seven keys);
  - doc 03:
    - the payments rows as the spec's deltas (actions, renamed and dropped codes);
    - the receipt, proof and webhook routes and the simulated checkout;
  - doc 04:
    - §4.2.6 as built (`payment_events` tenant, no payload; `provider_settlements.tax_paise`;
      the new payment columns; `receipt_sequences`; type `provider_fee`);
    - §4.5's offline and online flows as built;
  - doc 01 §1.6: A110–A119 as listed in the spec;
  - doc 09 §9.5: rows for `ONLINE_PAYMENT_EXPIRY_MINUTES`, `PAYMENT_CLAIMS_MAX_PENDING` and
    `SETTLEMENT_EXPECTED_DAYS`, and `PAYMENT_WEBHOOK_SECRET` "required in production";
  - GLOSSARY: Payment claim, Checkout, Provider event, Statement, and payment methods;
  - `docs/tech-debt.md`:
    - TD110: settlements are fetched by hand;
    - TD111: no provider refunds;
    - TD112: credit doesn't cross properties until feature 7;
    - KD110: no payment email until communications part 2;
    - KD111: the Razorpay webhook is configured by hand.
- Write ADR-025's text (from the spec) into this ticket's progress line for the coordinator.
  Don't edit `08-decisions.md`.

## Notes
- **Shared files touched:** `tests/db/read-only.test.ts`, `tests/db/isolation-and-audit.test.ts`,
  `src/server/export/registry.ts`, `scripts/seed-demo.ts`, `ARCHITECTURE.md`, `README.md`,
  `GLOSSARY.md`, docs 01/03/04/09, `docs/tech-debt.md`.
- **Not touched:** `permissions.ts` (no new permission), `.env.example` and `env.test.ts`
  defaults (the coordinator), `08-decisions.md`.
- The final report lists:
  - the env keys for `.env.example`;
  - the Razorpay dashboard webhook step;
  - that no new IAM is needed (receipts reuse `s3:PutObject` on `org/*`).
