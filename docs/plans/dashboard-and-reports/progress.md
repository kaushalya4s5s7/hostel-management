# Progress: dashboard-and-reports

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

Part 1 only. Part 2 (departures, the finance report) is specified after `payments-and-ledger`
and `checkout-and-settlement` merge.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | 01 | `src/server/reports/` (common, metrics/occupancy, metrics/vacancy, command-centre, lists, index); Overview "Today" block, `/reports`, `/reports/occupancy`, `/reports/vacancy`; nav "Reports". Decisions: service filters are `propertyId` + `page` (URL key `property`); "today" is computed in SQL per property time zone (`todayIn`), so no single server date; one REPEATABLE READ read-only transaction per view; metrics are three-way (`count`, `metric`, `page`), `rows` for export comes in 04. Gotchas: `newProperty(org, code, n)` + `moreBeds` makes a second room of the same type; archive a property before placing stays on it (archive refuses active stays); `tests/support/reports.ts` has the fixed clock (10 Jan 2027 09:30 IST), `placeHold`, `setCondition`. |
