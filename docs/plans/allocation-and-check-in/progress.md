# Progress: allocation-and-check-in

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | allocation-and-check-in-01 | Stays and holds: `stays` table (all columns for tickets 01–04 incl. `billing_start`, `backdated`, `from_hold_id`, `idempotency_key`, `check_in_key`) in migration 0024; custom 0025 `allocation_stays_constraints` (btree_gist created by the non-superuser `migrator`, `beds_id_property_key` + composite `stays_bed_fk`, `stays_bed_no_overlap` and `stays_resident_no_overlap` exclusions, period and check-in checks, RLS forced). `staysByBed`/`propertyHasActiveStays` real (take `now`; callers pass the Clock); conditions.test.ts mock removed (TD25 closes in ticket 06). `src/server/allocation` (`holdBed`, lazy expiry in `expireStaleHolds`, lock order resident, bed, property share; exclusion violations mapped outside the failed transaction by `mapStayConflict`). Errors `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`, `RESIDENT_HAS_HOLD`; audit `stay.held`. Bed panel on the resident page (property picked by a GET form `?bedProperty=`). A property with `hold_hours` 0 refuses a hold with no `hours` (VALIDATION_FAILED). Gotcha: `migrations.test.ts` lists the tables (added `stays`). |
