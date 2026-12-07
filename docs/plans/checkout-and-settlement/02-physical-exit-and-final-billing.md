---
type: ticket
id: checkout-and-settlement-02
feature: checkout-and-settlement
status: ready-for-agent
spec: docs/specs/checkout-and-settlement.md
depends_on: [checkout-and-settlement-01]
acs: [AC5, AC6, AC7]
---

# 02 Confirm the physical exit: end the stay, bill the last days, bed to cleaning (F10.3)

Physical exit, not notice, ends occupancy. Staff confirm the exit; the stay ends on the exit
date, the bed shows Cleaning on the board, the resident is checked out, and billing settles the
stay's days: credits for days billed at or after the exit, an invoice for days never billed.

## Steps
- **Schema** (one generated migration on `stays`): `exited_at?`, `exited_by?`,
  `keys_returned?`, `exit_idempotency_key?` with `UNIQUE(org_id, exit_idempotency_key)`. Check
  that feature 4's constraints and triggers on `stays` still allow the end-of-period update
  (transfer does the same).
- **Billing seam** `src/server/billing/final.ts`: `finalizeEndedStay(tx, stayId, actor, { now })`:
  - calls `reconcileEndedStay` (credits, A82);
  - when the stay's coverage ends before its end, bills the resident through the engine's
    single-resident path (`loadChunk` + `planChunk` + `billChunk` for one resident) with
    `periodStart` = the stay's billing period containing the day before the exit, or the next
    period start when that cycle key is already taken (spec "Final billing");
  - export it from `src/server/billing/index.ts`; unit-level tests live with this ticket.
- **Service** `src/server/settlement/exit.ts`: `confirmExit` ✱:
  - rules and codes as the spec (`NOTICE_REQUIRED`, `BACKDATE_NOT_ALLOWED` via
    `stay.backdate`, `VALIDATION_FAILED`, `INVALID_TRANSITION`);
  - one transaction, lock order resident → bed → stay → notice → billing's invoices →
    sequence; ends the stay `[start, exitDate)`, `ended`; notice `completed`; resident
    `checked_out`; bed `ready` → `cleaning`; `finalizeEndedStay`;
  - retry with the same key returns the first result; audit `stay.exited`.
- **UI:** on `/o/[orgSlug]/checkout/[stayId]` (new page, `checkout.view`): the notice and
  "Confirm exit" (date picker defaulting to today, "Keys returned", note); the Checkout page
  tile "Exits due in 7 days"; after exit, links to the credit and final invoices for
  `ledger.view` holders.
- **Errors** (append): `NOTICE_REQUIRED` (409). **Audit** (append): `stay.exited`.
- **Tests:** `tests/db/checkout-exit.test.ts`:
  - AC5 with the exact credit `319355`, the board state, `BED_NOT_SELLABLE` until
    `setBedCondition(ready)`, then a hold from the exit date;
  - AC6 both cases (never billed; January key taken after a transfer within the property) and
    the 1 Feb run issuing nothing for the resident; the billing invariant helper;
  - AC7 rules (warden vs admin backdate, maintenance bed kept, no notice);
  - a cycle run and an exit for the same resident on separate connections serialise (no
    deadlock, no double billing).

## Notes
- **Shared files:** `schema.ts`, `drizzle/`, `errors.ts`, `audit/actions.ts`,
  `src/server/billing/final.ts` + `billing/index.ts` (new file, one export line),
  `migrations.test.ts`.
- **Money:** never run this ticket headless (`scripts/loop.sh`, CLAUDE.md).
- Stay credits and the final invoice write billing's own audit rows (`invoice.credited`,
  `invoice.issued`) with the exiting member as actor; the exit's own row is `stay.exited`.
- If feature 6 has merged, the AC6 invariant is Σ receivable = Σ invoice totals − Σ payments;
  before that, payments are 0.
