---
type: ticket
id: dashboard-and-reports-06
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: [dashboard-and-reports-04]
acs: [AC19, AC20]
---

# 06 Departures: tile, drill-down and export

Behaviour you can observe: the Overview shows "Departures" (count, "N late"); it opens
`/reports/departures` with exactly that many rows; Export gives the same rows.

## Steps
- `src/server/reports/metrics/departures.ts` (metric, count, page, same query three times, like
  arrivals); `listDepartures` + `departuresFiltersSchema` in `lists.ts`; `METRIC_PERMISSIONS.departures`
  = `["report.operations", "resident.view"]`; command centre metric; index exports.
- Catalogue entry `departures` (columns: property, bed, resident, exit date, late).
- Overview tile and `/reports/departures` page, link on the Reports index, `ExportButton`.
- Test `tests/db/reports-departures.test.ts` (AC19, AC20).

## Notes
- Shared files touched: `reports/index.ts`, `command-centre.ts`, `lists.ts`, `exports/catalogue.ts`
  (appended entries), the Overview page, the Reports index.
