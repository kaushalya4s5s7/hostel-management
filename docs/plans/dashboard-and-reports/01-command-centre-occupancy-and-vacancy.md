---
type: ticket
id: dashboard-and-reports-01
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: []
acs: [AC1, AC2, AC7]
---

# 01 Command centre tracer: occupancy and sellable vacancy, with drill-downs

The tracer. Behaviour you can observe: an owner's Overview shows "Occupancy" and "Sellable
vacancy" tiles for the properties in scope, with a property filter and "As of"; each tile opens
a Reports list with exactly that many rows. Every later metric plugs into the same shape.

## Steps
- **Module `src/server/reports/`** (new; reads only, no tables in this ticket):
  - `common.ts`: `ReportsDeps` (`clock`, `database`), the filter schemas (`property` optional
    uuid; unknown keys → `VALIDATION_FAILED`), `scopedActiveProperties(tx, ctx, propertyId?)`
    (the active properties in scope; an out-of-scope or foreign id → `NOT_FOUND`; an archived
    one in scope → empty), `todayFor(clock)` = `propertyDate(now)`.
  - `metrics/occupancy.ts` and `metrics/vacancy.ts`: each exports one query builder used three
    ways: `count`, `page(offset, limit)` (stable order: property code, room number, bed code,
    id) and, in ticket 04, `rows(asOf)` for exports. Occupancy = checked-in active stays of
    kind `stay`; vacancy = `ready`, non-archived beds of active properties with no row matching
    `liveStayCondition(now)` (reuse it from `src/server/inventory/stays.ts`, don't copy it).
    Physical capacity from `countBeds` (inventory) or one equivalent aggregate.
  - `command-centre.ts`: `commandCentre(ctx, {propertyId?}, deps)` → `{ asOf, properties,
    metrics: { occupancy?, vacancy? } }`, all metrics in one read-only `withTenant` transaction
    at `REPEATABLE READ`; a metric is present only if the caller holds its permissions
    (spec table; this ticket: `report.operations` + `property.view`).
  - `lists.ts`: `listOccupancy`, `listVacancy` (`page`, 20 per page; same permissions; the
    total is the same `count`).
  - `index.ts`: the public surface.
- **Pages:**
  - `src/app/o/[orgSlug]/page.tsx`: for `report.operations` holders, a "Today" block above the
    properties list: the property select (`?property=`, "All properties" first), the two tiles
    as links (text carries the full meaning: "12 of 40 beds occupied, 30.0 %", "8 of 30 sellable
    beds vacant") and "As of hh:mm". Others see the page as today.
  - `src/app/o/[orgSlug]/reports/page.tsx` (index), `reports/occupancy/page.tsx`,
    `reports/vacancy/page.tsx`: `PageHeader`, the property filter, a table (`tableClasses`), 20
    per page, `EmptyState`; each page `forbidden()` unless `report.operations` + `property.view`
    (ADR-022). Rows link to the property board.
  - Nav: append a "Reports" section (`report.operations`) in `src/components/shell/nav-items.ts`
    and its test.
- **Tests** (`tests/db/reports-occupancy.test.ts`, real Postgres, fake clock):
  - AC1: two active properties + one archived; stays of every kind and status; an occupied bed
    under `maintenance`; archived beds; zero-bed property → 0 %.
  - AC2: every condition; live hold, expired hold (expired by the clock only), expected arrival,
    occupied; per property equal to `boardFor(...).summary.byState.vacant` and
    `listVacantBeds(...).length`.
  - AC7: warden scoped to P1; `property=P2` and a foreign id → `NOT_FOUND`; archived in scope →
    zeros; `property=nonsense` or an extra key → `VALIDATION_FAILED`.
  - count = list total = rows read across all pages (the AC6 shape, completed in ticket 02).

## Notes
- **Shared files touched:** `src/app/o/[orgSlug]/page.tsx` (one block, keep the existing
  tiles), `src/components/shell/nav-items.ts` (+ test). No schema, no env, no migration.
- Read `node_modules/next/dist/docs/` for `searchParams` on pages before writing them.
- Don't cache anything (ADR-019): pages are dynamic.
- No ARCHITECTURE or doc edits here; ticket 05 writes them.
