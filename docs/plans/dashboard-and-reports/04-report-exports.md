---
type: ticket
id: dashboard-and-reports-04
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: [dashboard-and-reports-02, dashboard-and-reports-03]
acs: [AC13, AC14, AC15]
---

# 04 Report exports: CSV, Excel and PDF as jobs, Your exports, download route

Behaviour you can observe: on any Reports list or the Expenses list, "Export" → format → the
file appears under Your exports a few seconds later and downloads through a 60 s link; its rows
are exactly the list's rows.

## Steps
- **Dependency:** `pnpm add exceljs@<latest 4.x> --save-exact` (ADR-016, MIT). Confirm
  `pnpm build` passes; add it to `serverExternalPackages` only if the build needs it (read
  `node_modules/next/dist/docs/` first).
- **Env** (append): `EXPORT_MAX_ROWS` (250000), `EXPORT_PDF_MAX_ROWS` (2000, 1–10,000),
  `EXPORT_KEEP_DAYS` (7, 1–30).
- **Schema** (generated `report_exports` + custom `report_exports_rls`, next free numbers): the
  spec's Data section; RLS enabled and forced; add the table to `tests/db/migrations.test.ts`;
  `report_exports` into `EXPORT_EXCLUDED` with its reason.
- **`src/server/reports/exports/`:**
  - `catalogue.ts`: the six reports (`occupancy`, `vacancy`, `arrivals`, `overdue`, `tickets`,
    `expenses`) → own permissions, filter schema, column headers, and the `rows(tx, asOf,
    filters, afterKey, limit)` reader of tickets 01–03 (keyset pages; no second definition of
    any metric);
  - `request.ts`: `requestExport` ✱ (permissions, scope, count, `TOO_MANY_ROWS` cases,
    idempotency, row + `enqueue(tx, {type: 'report.export', dedupKey: 'report_export:<id>'})`
    + audit `report_export.requested` in one transaction, `kickJobs` after commit; support
    context → `FORBIDDEN`);
  - `job.ts`: the `report.export` handler (re-check the requester's membership, role and scope;
    stream with `storage.writeObject`; `ready` or `failed` + reason; abort on error so nothing
    is left); register it in `src/server/jobs/handlers.ts`;
  - `writers/csv.ts` (`src/lib/csv`), `writers/xlsx.ts` (ExcelJS streaming `WorkbookWriter`
    into the object writer; escape formula-leading text like `formatCell`), `writers/pdf.tsx`
    (`@react-pdf/renderer`, A4 landscape: title, organisation, filters in words, "As of", table,
    "N rows"); money as rupees from paise with integer arithmetic;
  - `download.ts`: `authorizeExportDownload` (requester only, permissions and scope now, `ready`
    within `EXPORT_KEEP_DAYS`, audit `report_export.downloaded`), `listOwnExports`,
    `continueReportExports` (the kick).
- **Route:** `src/app/api/exports/[exportId]/route.ts` (GET, `?org=`): 302 / 202
  `{"status":"pending"}` / one 404 body.
- **UI:** an `ExportButton` (format menu, idempotency key, pending state, "Preparing… see Your
  exports") on the five Reports lists and the Expenses list, shown only with `report.export` and
  the report's permissions; `/reports/exports` page (own exports, 20 per page, polling kick while
  any is queued or running, failure reason in words).
- **Purge:** in `src/server/platform/purge.ts`, add `report_exports.storage_key` to the keys
  deleted in step 1.
- **Tests:**
  - `tests/db/report-exports.test.ts`: AC13 (each report × each format: CSV parsed back, Excel
    read back with `exceljs`, PDF text via the renderer's output; rows equal the list's rows for
    the same filters and instant; formula escaping; 123456 paise → 1234.56); AC14 (every refusal
    with nothing written; idempotency; rollback leaves no job; role lost before the job →
    `failed`/`forbidden`, no object).
  - `tests/db/report-exports-route.test.ts`: AC15 (call the handler with `Request`s: 302, audit
    per download, 202, every 404 case, expiry with the fake clock).

## Notes
- **Shared files touched:** `package.json` / lockfile (exceljs), `src/server/env.ts`,
  `src/server/db/schema.ts`, `drizzle/` (two files), `src/server/audit/actions.ts`,
  `src/server/jobs/handlers.ts` (one registration), `src/server/export/registry.ts`
  (`EXPORT_EXCLUDED` line), `src/server/platform/purge.ts` (one select), `tests/db/migrations.test.ts`.
- One job attempt writes the whole file within `JOB_BATCH_SECONDS`; no mid-file resume (spec
  Decision 8). A timeout → `failed`/`timeout`.
- The route's `GET /api/exports/:exportId` row in doc 03 gains `?org=`; ticket 05 edits doc 03.
- Deploy: the compute role already has `s3:PutObject` on `org/*` (billing-07) and multipart
  upload (org export); nothing new.
