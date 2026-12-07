# Progress: properties-and-inventory

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec drafted from PRD FR-01/FR-02 (doc 01 F1.1–F2.4); 5 tickets, one per PRD capability; awaiting human approval |
| 2026-12-07 | — | Spec approved by the human; build in ticket order 01→05 by one builder, light mode (quick gate per commit, smoke at the end) |
| 2026-12-07 | 01 | `properties` table (+RLS, composite FK from `membership_properties`), `property.view` permission (doc 03 row), `src/server/inventory` (create/update/list/get; `countBeds` and `staysByBed` are stubs until 03 / feature 4), `setMemberProperties` in identity (staff page scope dialog), Properties list/new/settings pages + nav. AC3 against real beds is tested in 03 (no beds table yet); isolation sweep list extended now because the full hook runs it |
| 2026-12-07 | 02 | `blocks`/`floors` (+RLS), `upsertBlock`/`upsertFloor`/`listStructure`, `archiveProperty`, `assertPropertyWritable` (locks the property FOR SHARE; archive and updateProperty take FOR UPDATE, so a write never interleaves with an archive); Structure tab, archive dialog on Settings; `property.archived` etc. in AUDIT_ACTIONS and the sweep. List rows link to Structure until the board (05) |
| 2026-12-07 | 03 | `room_types`, `rate_cards`, `rooms`, `beds` (+RLS, composite FKs keep block/floor/type inside the property, `beds(org_id, property_id, condition)` index); `upsertRoomType`, `setRateCard`, `currentRate`, `createRoom` (room + beds in one transaction), `addBeds` (room row locked, over capacity needs `confirmOverCapacity`), `archiveBed`; `countBeds` now reads real beds (AC3 tested); `MAX_BEDS_PER_ROOM` in env/README/doc 09; Rooms tab. A bed's condition shows as plain text until 04 adds `bedState` |
| 2026-12-07 | 04 | `setBedCondition` (`inventory.condition`, reason, `BED_OCCUPIED` on block, no-op when unchanged, audited before/after), pure `bedState` in `src/lib/bed-state.ts` (precedence blocked > occupied > maintenance > cleaning > reserved > vacant; `BedStateBadge` re-exports the types), `bedAllocatable(tx, bedId)` exported from `src/server/inventory`; condition dialog on the Rooms tab. `conditions.test.ts` mocks `staysByBed` to prove `BED_OCCUPIED` until feature 4 |
