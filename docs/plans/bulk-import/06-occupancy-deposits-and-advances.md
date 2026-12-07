---
type: ticket
id: bulk-import-06
feature: bulk-import
status: ready-for-agent
spec: docs/specs/bulk-import.md
depends_on: [bulk-import-05]
acs: [AC18, AC19]
---

# 06 Current occupancy, deposits already held and advance credits (part 2)

**Do not claim before feature 6 (`payments-and-ledger`) is merged into `integration`:** this
ticket records opening payments through its payment function. Everything else in the feature
ships without it.

## Steps
- Kind `occupancy` (owner and admin; `allocation.checkin` on the property): resident by phone,
  bed by code in the property, moved-in date, monthly rate, cycle, deposit agreed, deposit
  already paid; template and mapping from the field table; the batch's cutover date required.
- Dry run: bed allocatable and vacant (`BED_NOT_ALLOCATABLE`), resident without an active stay
  (`RESIDENT_HAS_STAY`), moved-in ≤ cutover (`OUT_OF_RANGE`), paid ≤ agreed
  (`DEPOSIT_ABOVE_AGREED`), a bed or resident twice in the file (`DUPLICATE_IN_FILE`).
- Commit, per row in a savepoint: assign + check in through the allocation internals with
  check-in date = moved in and billing start = max(cutover, moved in); when paid > 0, issue the
  stay's deposit invoice (billing's function, so the cycle run skips it) and record an opening
  payment allocated to it through feature 6 (method `opening_balance`, provenance, no receipt
  mail).
- Opening balances: allow a negative amount, recorded as an unallocated opening payment (credit)
  through feature 6; the control total is signed.
- Demo: one occupancy batch in the demo seed if the demo property has a vacant bed.
- Docs: A164 in doc 01; doc 03/04 rows; README bullet amended; register any gap as TD12x.
- Tests (first): AC18 (first cycle run bills from the cutover; no second deposit invoice;
  exclusion constraints hold under a retried commit), AC19 (ledger balanced, `deposit_liability`
  holds the deposit, amount due 0).

## Notes
- If feature 6's payment function cannot take a `opening_balance` method without a change to
  its module, stop and report to the coordinator (it is that feature's file).
