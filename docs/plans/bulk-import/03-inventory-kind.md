---
type: ticket
id: bulk-import-03
feature: bulk-import
status: ready-for-agent
spec: docs/specs/bulk-import.md
depends_on: [bulk-import-02]
acs: [AC8, AC9]
---

# 03 Import room types, rooms and beds into a property

An owner loads a property's rooms-and-beds sheet in one go; the plan's bed quota holds.

## Steps
- Field table for `inventory` (room type, capacity, monthly rate, room number, bed code, block,
  floor, accessible); template and mapping come from it (ticket 02).
- Dry run: rows grouped by room number must agree (`CONFLICTING_ROOM`); bed codes taken in the
  property → `exists`, twice in the file → `DUPLICATE_IN_FILE`; capacity bounds; block and floor
  by name (created if missing, like the structure form); new beds counted against the plan's
  remaining quota → `PLAN_LIMIT_BEDS` on the new-bed rows and a batch-level error.
- Commit: per chunk, room types first (`room_type.created` + first rate card from the cutover
  date or today), then rooms with their beds (`room.created`) or beds added to an existing room
  (`beds.added`), through the inventory internals with the job's transaction and
  `assertQuota` per chunk; `inventory.manage` checked on the property; rows that fail at
  commit isolated (savepoints).
- `commitImport` refuses a batch with the quota error (`PLAN_LIMIT_BEDS`).
- Tests (first): AC8 (2 types, 3 rooms, 7 beds, an existing room and code), AC9 (quota at dry
  run and shrinking before commit).

## Notes
- The inventory functions open their own `withTenant`; extract or reuse the inner
  transaction-taking parts (as billing did for `reconcileEndedStay`) instead of nesting
  transactions (nesting is refused).
- Shared file: `src/server/inventory/*` (read, plus exporting the transaction-taking internals
  if they aren't already).
