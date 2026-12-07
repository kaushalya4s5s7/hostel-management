---
type: ticket
id: dashboard-and-reports-07
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: [dashboard-and-reports-04]
acs: [AC21, AC22, AC23]
---

# 07 Finance report service: accrual, cash, dues, deposits, expenses, net

Behaviour you can observe: `financeReport(ctx, {from, to, propertyId})` returns the figures of
the spec's Part 2 and the drill-down rows each figure sums, all from one read-only REPEATABLE
READ snapshot. No migration (reads the ledger, payments, allocations, expenses).

## Steps
- `src/server/reports/finance.ts`: `financeReport`, `financeRows(kind)` for `income`, `payments`,
  `refunds`, `providerFees`, `balances`; expenses by category through the expenses queries;
  property attribution as AC23; `opening_balance` transactions never income.
- `financeFiltersSchema` (from, to required, at most 366 days); `report.finance` required.
- Test `tests/db/reports-finance.test.ts` (AC21, AC22, AC23): fixed postings through the real
  billing and payments writers.

## Notes
- Doc 01 A138 (finance report definitions) is registered in this ticket's docs step.
