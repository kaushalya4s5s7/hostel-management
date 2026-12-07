---
type: ticket
id: billing-04
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: [billing-03]
acs: [AC13, AC14, AC15]
---

# 04 Fees, extras, discounts, concessions and ad-hoc invoices (F7.2)

Stays get recurring charges with effective dates, the run bills them like rent with the discount
cap, and one-off charges go on ad-hoc invoices.

## Steps
- **Schema** (migrations **0035** generated `billing_charges`, **0036** custom
  `billing_charges_rls`):
  - `charge_templates(id, org_id, property_id, name, kind fee|extra|discount|concession,
    monthly_paise > 0, archived_at, created_by, timestamps)`, with a unique `(property_id,
    lower(name)) WHERE archived_at IS NULL`;
  - `stay_charges(id, org_id, stay_id, template_id?, kind, description, monthly_paise > 0,
    effective_from, effective_to?, ended_by?, idempotency_key, created_by, created_at)`, with
    `CHECK (effective_to IS NULL OR effective_to > effective_from)` and a unique
    `(org_id, idempotency_key)`;
  - composite foreign keys to the property and stay; RLS forced.
- **Services** (`src/server/billing/charges.ts`):
  - `upsertChargeTemplate` and `archiveChargeTemplate`;
  - `addStayCharge` ✱ (a checked-in or expected stay, not ended/cancelled/hold → else
    `INVALID_TRANSITION`; `effective_from` ≥ the stay's start) and `endStayCharge` (sets
    `effective_to`, ≥ `effective_from` + 1 day);
  - audit `charge_template.saved`, `charge_template.archived`, `stay_charge.added`,
    `stay_charge.ended`.
- **Engine:**
  - for each billed piece of a stay, the charges of the stay's chain (follow
    `previous_stay_id`) overlapping the piece, clipped to their effective dates, prorated with
    the same `roundHalfUp`;
  - fee and extra lines are positive, discount and concession lines negative, each with
    `stay_charge_id` and its period;
  - the discount cap: cut from the last negative lines in creation order, flag `capped`, so
    the total ≥ 0.
- **Ad-hoc** (`src/server/billing/adhoc.ts`): `issueAdhocInvoice` ✱ (`billing.invoice`), as in
  the spec (1–20 lines, total ≥ 0, due date ≥ today, a resident with a checked-in stay in that
  property) → number, snapshot, posting, audit `invoice.issued`, no late-fee job.
- **UI:**
  - charge templates on `/billing/settings` (per property: add, rename, archive);
  - the resident page gains a "Billing" panel (`src/components/billing/resident-billing.tsx`):
    the charges of the current stay (add from a template or custom, end) and the resident's
    invoices. The panel is shown to `ledger.view` holders; edit controls only for
    `billing.configure`. The form notes "Days already invoiced are not changed; use an
    adjustment";
  - `/billing/invoices/new` (ad-hoc form: resident search within scope, lines editor in
    rupees).
- **Tests:**
  - `tests/db/billing-charges.test.ts` (AC13, AC14): the spec's three charge cases, the
    discount and cap example (concession capped to 3,500, total 0), the ledger split by
    account, charges following a transfer, the validation codes, an idempotent add;
  - `tests/db/billing-adhoc.test.ts` (AC15);
  - append the four new actions to `SERVER_ACTIONS` and the five audit cases to `AUDIT_CASES`;
  - add the two tables to `migrations.test.ts`.

## Notes
- **Shared files:** `schema.ts`, `drizzle/` 0035–0036, `audit/actions.ts`, the isolation test,
  `migrations.test.ts`.
- **Resident page:** `src/app/o/[orgSlug]/residents/[residentId]/page.tsx` gains one panel
  (residents is merged; no parallel track touches it). Keep the change to one import and one
  element.
- Closes TD61 (a dated rate change is a recurring extra or discount): update
  `docs/tech-debt.md`.
