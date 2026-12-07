# Progress: properties-and-inventory

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec drafted from PRD FR-01/FR-02 (doc 01 F1.1–F2.4); 5 tickets, one per PRD capability; awaiting human approval |
| 2026-12-07 | — | Spec approved by the human; build in ticket order 01→05 by one builder, light mode (quick gate per commit, smoke at the end) |
| 2026-12-07 | 01 | `properties` table (+RLS, composite FK from `membership_properties`), `property.view` permission (doc 03 row), `src/server/inventory` (create/update/list/get; `countBeds` and `staysByBed` are stubs until 03 / feature 4), `setMemberProperties` in identity (staff page scope dialog), Properties list/new/settings pages + nav. AC3 against real beds is tested in 03 (no beds table yet); isolation sweep list extended now because the full hook runs it |
