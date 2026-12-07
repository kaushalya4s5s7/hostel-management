---
type: ticket
id: checkout-and-settlement-06
feature: checkout-and-settlement
status: ready-for-agent
spec: docs/specs/checkout-and-settlement.md
depends_on: [checkout-and-settlement-05]
acs: [AC16, AC17, AC18, AC19, AC20, AC22]
---

# 06 Permission matrix, isolation, read-only, export, demo and docs

Closes the feature: every role against every checkout action, tenant and property isolation,
read-only organisations, the export registry, the demo seed and the documents.

## Steps
- **Permissions** (AC16): `tests/db/checkout-permissions.test.ts`, every role × every checkout
  action and page, as the spec lists; nothing written on any refusal; maintenance gets 403
  from every `/checkout` page (`forbidden()`, ADR-022) and no nav section.
- **Isolation** (AC17): append every new action and the evidence route to `SERVER_ACTIONS` in
  `tests/db/isolation-and-audit.test.ts`; P1/P2 scope checks for lists and ids; check the new
  tables are in the RLS catalogue test.
- **Audit** (AC18): append the ten audit cases to `AUDIT_CASES`; each row complete (actor,
  role, entity, property, reason where required); a failed write writes none.
- **Read-only** (AC19): append every checkout write to `tests/db/read-only.test.ts`
  (read-only and closed; resident notice and dispute included); pages, portal and the evidence
  route still answer.
- **Export** (AC20): confirm the four entries; an organisation export contains the four CSVs
  (`tests/db/org-export.test.ts` case).
- **Demo** (AC22): `seedDemoCheckout` in `src/server/settlement/demo.ts`, called from
  `scripts/seed-demo.ts` after billing's seed: one active notice, one exited stay with a
  pending settlement (two deductions, one evidence file), one refunded settlement; through the
  real services with a fake clock and fixed idempotency keys, so seeding twice changes nothing;
  `tests/db/demo-checkout.test.ts`.
- **Docs:**
  - `ARCHITECTURE.md`: rows for `src/server/settlement`, `src/lib/settlement.ts`,
    `billing/final.ts`, the checkout pages and actions, the evidence route; "Where do I change…"
    for a deduction category;
  - `README.md`: features and the demo section (no new config keys);
  - doc 03: the checkout rows and codes as the spec's deltas, the evidence route,
    `checkout.view` (already added in ticket 01);
  - doc 04 §4.2.7 and §4.5: the tables and the flow as built (approval after exit, two ledger
    transactions);
  - doc 01 §1.6: A120–A129 as the spec lists (renumber if the coordinator assigned others);
  - GLOSSARY: *Dues offset*, *Credit due*, *Inspection*, *Computed exit date*;
  - `docs/tech-debt.md`: TD120, TD121, TD122, KD120 as the spec lists.

## Notes
- **Shared files:** `tests/db/read-only.test.ts`, `tests/db/isolation-and-audit.test.ts`,
  `tests/db/org-export.test.ts`, `scripts/seed-demo.ts` (one call), `ARCHITECTURE.md`,
  `README.md`, `GLOSSARY.md`, docs 01/03/04, `docs/tech-debt.md`.
- **Not touched:** `.env.example` and `env.ts` (no new keys); `08-decisions.md` (the
  coordinator moves the proposed ADR).
- **Tenant isolation:** never run headless.
