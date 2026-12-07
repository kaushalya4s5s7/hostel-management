---
type: ticket
id: properties-and-inventory-05
feature: properties-and-inventory
status: ready-for-agent
spec: docs/specs/properties-and-inventory.md
depends_on: [properties-and-inventory-04]
acs: [AC9, AC10, AC11]
---

# 05 Occupancy board, counts, isolation and audit sweep (F2.4, F1/F2 AC)

## Steps
- **`boardFor(ctx, propertyId, filters)`:**
  - returns block → floor → room → beds with their state;
  - the summary (physical, sellable, per state) is computed from the same rows it returns;
  - filters (state, block, floor) are allow-listed and invalid ones → `VALIDATION_FAILED`.
- **Page `/o/[orgSlug]/properties/[propertyId]`:**
  - the board, with `BedStateBadge` (label + colour + icon), filters in the URL, summary
    tiles, and the 320 px grouped list;
  - each bed links to its condition control.
- **Overview:** the overview page links to the board of each property in scope.
- **Sweep:** add every action of this feature to `tests/db/isolation-and-audit.test.ts`
  (another org's ids → `NOT_FOUND`, nothing changes; one complete audit row each) and to its
  action list.
- **Tests:** AC9 (summary = listed beds under filter combinations; 1,000-bed seed renders
  within budget), AC10, AC11.
- **Docs:** update ARCHITECTURE (the `src/server/inventory` module and pages), README feature
  list, and doc 03 rows (only where behaviour differs).
