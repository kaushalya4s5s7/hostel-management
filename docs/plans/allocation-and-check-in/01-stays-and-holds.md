---
type: ticket
id: allocation-and-check-in-01
feature: allocation-and-check-in
status: ready-for-agent
spec: docs/specs/allocation-and-check-in.md
depends_on: []
acs: [AC1, AC2, AC3, AC6, AC7]
---

# 01 Stays, exclusion constraints and bed holds (F3.1, F3.4)

The tracer bullet: a warden holds a bed for a resident and the board shows it Reserved; when
the hold expires the bed is Vacant again, with no job running.

## Steps
- **Schema:** the `stays` table (doc 04 §4.2.4): kind hold/stay, status
  active/ended/cancelled/expired, `period daterange [start, end)`, `hold_expires_at`, rate,
  deposit and cycle snapshot, check-in fields, `previous_stay_id`, reasons, composite foreign
  keys to the bed (and its property) and the resident within the organisation. Append it in a
  block marked `feature 4 (allocation)` at the end of `schema.ts`.
- **Custom migration** `allocation_stays_constraints`: `CREATE EXTENSION IF NOT EXISTS
  btree_gist`, the two exclusion constraints of ADR-007 (bed: active rows of either kind; resident:
  active `kind = 'stay'`), `CHECK (kind <> 'hold' OR hold_expires_at IS NOT NULL)`, and RLS
  enabled + forced with the `tenant_isolation` policy. The indexes of doc 04 §4.3 for stays.
- **Inventory seam:** fill `src/server/inventory/stays.ts` (`staysByBed`: live hold or expected
  arrival → reserved, checked-in → occupied; an expired hold is nothing; `propertyHasActiveStays`)
  using the Clock's now. One query for all bed ids. Remove the `vi.mock` of stays from
  `tests/db/conditions.test.ts` and prove the refusals with real stays (closes TD25).
- **Service** `src/server/allocation/` (new module): `holdBed` (`allocation.manage`; resident and
  bed visible; bed row locked `FOR UPDATE`; `bedAllocatable` → `BED_NOT_SELLABLE`; expire this
  bed's stale holds; insert; exclusion violation → `BED_UNAVAILABLE`, mapped outside the failed
  transaction; one live hold per resident → `RESIDENT_HAS_HOLD`; same bed + same resident live
  hold → returned as is; resident's preferred property set to the bed's; audit `stay.held` naming
  any hold it expired).
- **Errors** (append): `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`, `RESIDENT_HAS_HOLD`. **Audit**
  (append): `stay.held`.
- **UI:** a "Bed" panel on `/o/[orgSlug]/residents/[residentId]` for `allocation.manage`: pick a
  property, then a vacant sellable bed (from the board's vacant filter), a start date and optional
  hours → "Hold bed". Server actions in a new file
  `src/app/o/[orgSlug]/residents/[residentId]/allocation-actions.ts`.
- **Tests:** `tests/db/allocation-holds.test.ts` (AC1, AC2, AC3 with the fake clock),
  `tests/db/stays-constraints.test.ts` (AC6: raw inserts as app_rw in `withTenant`),
  `tests/db/conditions.test.ts` (AC7 with real stays, plus a block racing a hold), the board test
  for Reserved/Vacant. Append `holdBed` to `SERVER_ACTIONS` and `stay.held` to `AUDIT_CASES` in
  `tests/db/isolation-and-audit.test.ts` (both lists fail until they are complete).

## Notes
- Shared files touched: `src/server/db/schema.ts` (append), `drizzle/` (one generated + one
  custom migration), `src/server/errors.ts` (append), `src/server/audit/actions.ts` (append),
  `src/server/inventory/stays.ts`, `tests/db/conditions.test.ts`,
  `tests/db/isolation-and-audit.test.ts` (append). Not touched: `permissions.ts`, `nav-items.ts`,
  `env.ts`.
- `btree_gist` is a trusted extension in Postgres 16; `migrator` has `CREATE` on the database
  (`scripts/db/bootstrap.ts`), so no superuser step. Drizzle can't express `EXCLUDE`: keep it in
  the custom migration and make sure the drift check stays green.
- ADR-007, doc 05 §5.1 (lazy expiry, race walk-through).
