---
type: ticket
id: dashboard-and-reports-05
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: [dashboard-and-reports-04]
acs: [AC16, AC17, AC18]
---

# 05 Read-only, support access, isolation and audit sweep, demo data, docs

## Steps
- **Read-only and support (AC16)** (`tests/db/reports-permissions.test.ts`):
  - a `read_only` organisation: command centre, every list, the receipt route,
    `requestExport`, the job and the download work; `recordExpense`, `voidExpense` and both
    receipt actions → `ORG_READ_ONLY` with no row or audit written;
  - append the expense writes to `tests/db/read-only.test.ts`, with `expenses` and
    `report_exports` in its row counts;
  - a support operator with an active grant: the permitted metrics and lists; `FORBIDDEN` on
    `requestExport` and every expense write.
- **Isolation, audit, registry (AC17):**
  - every new server action into `SERVER_ACTIONS` with its cross-organisation case, and the five
    audit actions into `AUDIT_CASES` (`tests/db/isolation-and-audit.test.ts`);
  - the RLS catalogue check covers `expenses` and `report_exports`; B can't read, insert for or
    update A's rows;
  - `tests/db/export-registry.test.ts` passes; `tests/db/purge.test.ts` gains: a purge deletes
    report export objects and anonymises expense vendors and descriptions.
- **Demo (AC18):** `seedDemoReports` in `src/server/expenses/demo.ts` (idempotent, demo
  organisation only, fixed idempotency keys, direct inserts under `withTenant` like
  `seedDemoBilling`, no per-row audit): about ten expenses over the last two months across
  categories, one with a small generated PNG receipt stored with `putObject`, one void. Check
  that the existing demo seeds already give non-zero arrivals, overdue dues and open tickets;
  add one expected arrival or one open ticket only if a metric would be 0. Call it from
  `scripts/seed-demo.ts`. Test `tests/db/demo-reports.test.ts` (seeding twice changes nothing).
- **Docs** (this ticket only):
  - `ARCHITECTURE.md`: rows for `src/server/reports`, `src/server/expenses`, the Reports and
    Expenses pages and the two routes; "Where do I change…" rows (a metric's definition, a new
    exportable report);
  - README: feature list, config table (`DASHBOARD_WINDOW_DAYS`, `EXPORT_MAX_ROWS`,
    `EXPORT_PDF_MAX_ROWS`, `EXPORT_KEEP_DAYS`), demo notes; doc 09 §9.5 rows;
  - GLOSSARY: Command centre, Metric, Drill-down, Expense, Expense receipt, Report export,
    Overdue;
  - doc 01 §1.6: A130–A137 (as numbered by the coordinator);
  - doc 03: the expense rows, `requestExport` delta, the two route rows;
  - doc 04: `expenses` as built, `report_exports`, the `documents.owner_type` change, the note
    that `expense_categories` is not built;
  - `docs/tech-debt.md`: TD130 (charts and trends), TD131 (custom expense categories), TD132
    (delete expired export files), TD133 (departures and finance report: part 2).

## Notes
- **Shared files touched:** `scripts/seed-demo.ts`, `tests/db/isolation-and-audit.test.ts`,
  the read-only and purge tests, and the docs above.
- `VITEST_MAX_WORKERS=2`; run only the test files you touched (PARALLEL.md).
