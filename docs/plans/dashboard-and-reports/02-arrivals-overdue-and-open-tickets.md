---
type: ticket
id: dashboard-and-reports-02
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: [dashboard-and-reports-01]
acs: [AC3, AC4, AC5, AC6, AC8]
---

# 02 Arrivals, overdue dues and open tickets, with per-role visibility

Behaviour you can observe: the command centre gains three tiles, each shown only to the roles
whose read permissions cover its data, and each opens its own Reports list whose total equals the
tile.

## Steps
- **Env** (append, block "dashboard-and-reports"): `DASHBOARD_WINDOW_DAYS` (7, 1–31). Not in
  `.env.example` (the coordinator adds it); add it to `env.test.ts` if that test lists keys.
- **Metrics** (same three-way shape as ticket 01: `count`, `page`, later `rows`):
  - `metrics/arrivals.ts`: expected arrivals (`kind = stay`, `status = active`,
    `checked_in_at` null) with start date `< today + window`; `late` = start date `< today`.
    Filter `window` 1–31 (default the env value). Order: start date, resident name, id.
    Permission: `report.operations` + `resident.view`.
  - `metrics/overdue.ts`: candidates = invoices of kind `cycle`/`adhoc`/`deposit`, status
    `issued`/`partially_paid`, `due_date < today`, in the properties counted; amounts from
    billing's `amountDue(tx, ids)` (import it from `src/server/billing`'s public surface, in
    chunks of ≤ 1,000 ids); keep those with amount due > 0. Filter `minDays` 0–365 (days
    overdue ≥ minDays). Metric: Σ amount, invoice count, distinct residents. Order: days overdue
    desc, number. Permission: `report.operations` + `ledger.view`.
  - `metrics/tickets.ts`: status in `open`/`assigned`/`in_progress`/`reopened`; `emergency`
    count; filter `priority`. Order: priority (emergency, high, normal, low), created_at, id.
    Permission: `report.operations` + `ticket.view`.
  - `commandCentre` returns the three when permitted; one snapshot for all five.
- **Pages:** `reports/arrivals`, `reports/overdue`, `reports/tickets` (filters above, 20 per
  page, `forbidden()` with the metric's permissions; rows link to the resident, invoice or
  ticket only when the viewer holds that permission); three more tiles on Overview, money with
  `formatPaise`.
- **Tests:**
  - `tests/db/reports-metrics.test.ts`: AC3 (fixed clock 10 Jan, window 7 and 1, late count,
    `window=0`/`32`), AC4 (due yesterday/today, void, adjustment invoice, −500 adjustment,
    adjusted to 0, deposit and ad-hoc, `minDays=2`, a UTC/IST boundary instant), AC5 (every
    status, emergency count, `priority=high`).
  - AC6 for all five metrics, with and without a property filter: tile = list total = rows read
    across every page, no duplicates.
  - AC8 (`tests/db/reports-roles.test.ts`): `commandCentre` per role returns exactly the spec's
    visibility table (owner, admin, warden, accountant, maintenance, a support operator with a
    grant); a source scan that every `src/app/o/[orgSlug]/reports/**/page.tsx` has its
    `forbidden()` guard with the right permissions (copy billing-07's scan); the nav shows
    "Reports" only to `report.operations` holders.

## Notes
- **Shared files touched:** `src/server/env.ts` (+ `env.test.ts` if needed),
  `src/app/o/[orgSlug]/page.tsx` (the same block as ticket 01).
- **Feature 6 dependency:** until payments merge, every past-due unpaid invoice is overdue.
  Don't special-case it; `amountDue` and the statuses are feature 6's seam.
- **Feature 7:** departures are part 2. Don't add a placeholder tile.
- Don't modify `src/server/billing/*`; only call its public `amountDue`. If it isn't exported
  from `src/server/billing/index.ts`, export it there (one line) and say so in progress.md.
