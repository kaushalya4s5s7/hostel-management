---
type: ticket
id: subscriptions-part-2-02
feature: subscriptions-part-2
status: ready-for-agent
spec: docs/specs/subscriptions-part-2.md
depends_on: [subscriptions-part-2-01]
acs: [AC3, AC4, AC9]
---

# 02 Request an export, download it, and the Account & data page (F17.2, F17.3)

## Steps
- **Schema** (`src/server/db/schema.ts`, appended in a `// subscriptions-part-2` block):
  - `org_exports` columns: org_id, requested_by, status `running`/`ready`/`failed`/`purged`,
    failure_reason, storage_key, size_bytes, sha256, row_counts jsonb, started_at, ready_at.
  - A partial unique index on `(org_id) WHERE status = 'running'`, and an index on
    `(org_id, started_at DESC, id)`.
  - Migration `0045_org_exports.sql` (generated), and `0046_subs2_org_exports_rls.sql`
    (custom: RLS + `tenant_isolation`; `app_rw` SELECT/INSERT/UPDATE, no DELETE).
  - Add `org_exports` to `EXPORT_EXCLUDED` with its reason, and to the
    `tests/db/migrations.test.ts` table list.
- **Permission:** add `org.export` (owner `all`, others `none`) to `PERMISSIONS`,
  `PERMISSION_MATRIX` and `PERMISSION_KIND` (`read`), and its doc 03 §3.5 row. Change the
  `org.owner` row's note to "(support access)".
- **Errors:** `TOO_MANY_ROWS` (409) in `src/server/errors.ts`, with its doc 03 §3.6 row.
- **Env:** `ORG_EXPORT_MAX_ROWS`, `ORG_EXPORT_BUDGET_SECONDS`, `ORG_EXPORT_MAX_PER_DAY` and
  `ORG_EXPORT_KEEP_DAYS` in `src/server/env.ts`, plus `env.test.ts` defaults. Leave
  `.env.example` alone and list the keys in the final report.
- **Service** (`src/server/export/service.ts`):
  - `requestOrgExport(ctx, deps)` checks, in order:
    - `authorize(org.export)`;
    - mark stale `running` rows failed;
    - return an existing running row;
    - the daily cap → `RATE_LIMITED`;
    - the precount → `TOO_MANY_ROWS`;
    - delete expired export objects.
  - It then runs `generateOrgExport(exportId, deps)` (three transactions, as in the spec) and
    returns `{ exportId, status }`.
  - `listOrgExports(ctx)` returns the last 10.
  - `exportDownload(ctx, exportId)` returns a presigned URL for a ready, unexpired export, and
    `NOT_FOUND` otherwise.
  - Audit actions `org_export.requested`, `.ready`, `.failed` and `.downloaded` in
    `src/server/audit/actions.ts`.
- **Route:** `src/app/api/org-exports/[exportId]/route.ts`. Copy the 404 discipline of
  `src/app/api/documents/[documentId]/route.ts`: every refusal is one 404, and success is 302
  with a 60 s link, attachment, `application/zip`.
- **Page:**
  - `src/app/o/[orgSlug]/account/page.tsx`: `getPageCtx`, then `forbidden()` without
    `org.export`.
  - `account/actions.ts`: `requestOrgExportAction`.
  - Components in `src/components/account/`: export panel, export list, pending state.
  - "Account & data" in the user menu for owners (`src/app/o/[orgSlug]/layout.tsx` links).
- **Tests:**
  - `tests/db/org-export.test.ts` (AC3, with injected budget, cap, clock and storage);
  - `tests/db/org-export-route.test.ts` (AC4: the route handler called with real sessions,
    as in the documents route tests);
  - sweep entries in `tests/db/isolation-and-audit.test.ts` (`SERVER_ACTIONS`,
    `AUDIT_CASES`).

## Notes
- The support context must get `FORBIDDEN` (not in `SUPPORT_VIEW_PERMISSIONS`); assert it.
- Read-only: test the request in `read_only` through `setSubscriptionStatus`.
- Shared files: schema.ts, permissions.ts + doc 03, errors.ts, env.ts, audit/actions.ts,
  isolation-and-audit test, the management layout's user-menu links. Append only, in
  `// subscriptions-part-2` blocks.
