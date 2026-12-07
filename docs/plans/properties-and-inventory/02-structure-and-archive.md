---
type: ticket
id: properties-and-inventory-02
feature: properties-and-inventory
status: ready-for-agent
spec: docs/specs/properties-and-inventory.md
depends_on: [properties-and-inventory-01]
acs: [AC4, AC5]
---

# 02 Blocks, floors and archiving a property (F1.1, F1.3)

## Steps
- **Schema:** `blocks` (property_id, name) and `floors` (property_id, label, level), each
  `UNIQUE(property_id, name/label)`, with RLS.
- **Service:** `upsertBlock` and `upsertFloor` (`inventory.manage`, `NAME_TAKEN`, audited).
- **`archiveProperty`:** needs a reason; sets status `archived` (and `archived_at`). Audit
  `property.archived`. `HAS_ACTIVE_STAYS` comes from `staysByBed`, which is empty until
  feature 4.
- **Read-only guard:** `assertPropertyWritable(tx, propertyId)` is used by every inventory
  write; an archived property → `INVALID_TRANSITION`.
- **UI:** a property "Structure" tab (blocks and floors list + add/rename) and an
  "Archive property" confirmation dialog with a required reason.
- **Tests:** AC4; AC5 (writes refused after archive, rows kept, and a harness check that no
  `delete from properties|rooms|beds` exists in `src/`).
