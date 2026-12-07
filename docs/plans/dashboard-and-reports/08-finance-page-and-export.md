---
type: ticket
id: dashboard-and-reports-08
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: [dashboard-and-reports-07]
acs: [AC24]
---

# 08 Finance page and export

Behaviour you can observe: `/reports/finance` shows both views, deposits in their own block, and
Export (CSV, Excel, PDF) gives one row per figure.

## Steps
- Catalogue entry `finance` (columns section, line, amount) reading the report's figures
  (`permissions: ["report.finance"]`, filters from/to/propertyId).
- `/reports/finance` page (date range form, property filter, blocks), link on the Reports index
  for `report.finance`.
- Test: append to `tests/db/reports-finance.test.ts` (AC24, CSV and Excel read back, PDF title).
- Docs: doc 01 A138-A139, ARCHITECTURE and GLOSSARY lines, progress.md.
