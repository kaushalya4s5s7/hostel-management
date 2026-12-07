---
type: ticket
id: properties-and-inventory-04
feature: properties-and-inventory
status: ready-for-agent
spec: docs/specs/properties-and-inventory.md
depends_on: [properties-and-inventory-03]
acs: [AC8]
---

# 04 Bed conditions and allocatability (F2.2, F2.3)

## Steps
- **`setBedCondition`:** `inventory.condition`; reason required; `BED_OCCUPIED` when blocking
  a bed with a stay; audit `bed.condition_changed` with before/after.
- **`bedState(bed, stays)`:** the shown state (vacant / reserved / occupied / cleaning /
  maintenance / blocked), as one pure function.
- **`bedAllocatable(tx, bedId)`:** false for a non-ready or archived bed or an archived
  property. Exported from `src/server/inventory/index.ts` for feature 4.
- **UI:** a condition change control (select + reason) on a bed, reachable from the board and
  the room list, for warden and maintenance too.
- **Tests:** AC8 (every role in the matrix, `bedAllocatable` truth table, the pure function's
  table).
