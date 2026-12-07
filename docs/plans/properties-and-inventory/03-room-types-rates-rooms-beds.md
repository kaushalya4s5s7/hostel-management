---
type: ticket
id: properties-and-inventory-03
feature: properties-and-inventory
status: ready-for-agent
spec: docs/specs/properties-and-inventory.md
depends_on: [properties-and-inventory-02]
acs: [AC6, AC7]
---

# 03 Room types, rate cards, rooms and beds (F2.1)

## Steps
- **Schema:** `room_types`, `rate_cards`, `rooms` and `beds` (doc 04 §4.2.2: unique keys,
  amount checks, `condition` default `ready`, `archived_at`), plus the
  `beds(org_id, property_id, condition)` index and RLS.
- **Services:**
  - `upsertRoomType`; `setRateCard` (`RATE_DATE_TAKEN`);
  - `currentRate(roomTypeId, today)`, where today is in the property's timezone through the
    Clock;
  - `createRoom` with beds in one transaction: default codes `<room>-A…`, editable,
    `ROOM_NUMBER_TAKEN` / `BED_CODE_TAKEN` from the constraints;
  - `addBeds`: over capacity needs `confirmOverCapacity`;
  - `archiveBed` with a reason (`BED_OCCUPIED` through `staysByBed`).
  All are audited and all call `assertPropertyWritable`.
- **`MAX_BEDS_PER_ROOM`:** add to the env module, `.env.example` (name only, appended),
  README and doc 09.
- **UI:** a property "Rooms" tab: room types with their current rate and a rate history form;
  a room list; a create-room form with editable bed codes; add beds; archive bed.
- **Counts:** ticket 01's counts now read real beds.
- **Tests:** AC6 (including the all-or-nothing transaction on a duplicate bed code); AC7;
  concurrency (two `createRoom` calls with the same number → one wins).
