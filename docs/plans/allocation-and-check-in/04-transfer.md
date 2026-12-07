---
type: ticket
id: allocation-and-check-in-04
feature: allocation-and-check-in
status: ready-for-agent
spec: docs/specs/allocation-and-check-in.md
depends_on: [allocation-and-check-in-03]
acs: [AC12, AC13]
---

# 04 Transfer with effective date, reason and rate (F3.3, F3.4)

## Steps
- **`transferResident`** ✱ (`allocation.manage`): old stay locked, must be active and checked in
  (`INVALID_TRANSITION`); target bed visible, different (`VALIDATION_FAILED`) and allocatable
  (`BED_NOT_SELLABLE`); effective date after the old start and not after today
  (`EFFECTIVE_DATE_INVALID`), before today only with `stay.backdate` (`BACKDATE_NOT_ALLOWED`);
  reason required. In one transaction: old stay → `ended`, period `[start, effectiveDate)`; new
  checked-in stay `[effectiveDate, …)` on the target, `previous_stay_id` = old, new rate or the
  old one, old deposit and cycle; the same resident's live hold on the target closed; old bed
  condition → `cleaning`; resident's preferred property → the target's. An exclusion violation
  rolls everything back → `BED_UNAVAILABLE`. Idempotency key as in ticket 02. Audit
  `stay.transferred` (reason, from/to bed, old/new rate, effective date).
- **Errors** (append): `EFFECTIVE_DATE_INVALID`. **Audit** (append): `stay.transferred`.
- **UI:** "Transfer" on a checked-in stay: property, vacant bed, effective date (today by
  default; earlier dates only for `stay.backdate`), reason, new monthly rate pre-filled with the
  current one.
- **Tests:** `tests/db/allocation-transfer.test.ts`: AC12 (old stay's start and rate unchanged,
  periods adjacent without gap or overlap, board Cleaning/Occupied, cross-property transfer),
  AC13 (taken target and a racing assignment → old stay, old bed and audit log unchanged; held
  target consumed; same-key retry). Append the action and the audit case to the sweep.

## Notes
- Shared files touched: `errors.ts`, `audit/actions.ts`, `tests/db/isolation-and-audit.test.ts`
  (appends). The old bed's condition is written through `tx` in the allocation transaction, so
  `setBedCondition`'s audit is not involved (one audit row: `stay.transferred`).
- "Transfer preserves past billing" (F3 AC) is proved on the stay rows now; feature 5's billing
  tests will prove it on invoices.
