---
type: ticket
id: bulk-import-01
feature: bulk-import
status: ready-for-agent
spec: docs/specs/bulk-import.md
depends_on: []
acs: [AC2, AC4, AC12]
---

# 01 Import residents from a CSV, end to end (tracer)

The thinnest path through every layer: an owner uploads a residents CSV for a property, maps
its columns, dry-runs it, commits it, and the valid rows become `prospect` residents. Later
tickets widen it (XLSX, duplicates, report, other kinds) without changing its shape.

## Steps
- **Schema** (one generated migration for the tables, one custom `bulk_import_rls`):
  - `import_batches(id, org_id, property_id, kind, status, file_name, content_type,
    size_bytes, storage_key, file_sha256, headers jsonb, mapping jsonb, cutover_date, source,
    note, row_count, counts jsonb, cursor_row, control_count, control_total_paise, last_error,
    created_by, created_role, created_at, committed_at)`; statuses `pending_upload`, `uploaded`,
    `parsing`, `parsed`, `mapped`, `validating`, `validated`, `committing`, `committed`,
    `failed`, `cancelled`; kinds `inventory`, `residents`, `opening_balances`, `occupancy`;
  - `import_rows(id, org_id, batch_id, row_number, data jsonb, outcome, errors jsonb,
    resolution, target_id, committed_at)` with `UNIQUE(batch_id, row_number)`;
  - `UNIQUE(org_id, kind, file_sha256) WHERE status <> 'cancelled' AND file_sha256 IS NOT
    NULL`; composite foreign keys to `properties(id, org_id)`; RLS enabled and forced on both
    (the template of `jobs`); `app_rw` never deletes either.
- **Storage:** `FileStorage.getObject(key, maxBytes)` (S3 `GetObjectCommand`, local read),
  refusing an object above `maxBytes`.
- **Module `src/server/imports/`** (`index.ts` the only entry; dependency-cruiser rule like
  billing's): `requestImportUpload`, `confirmImportUpload` (existence, UTF-8/NUL check for CSV,
  SHA-256, the existing-batch rule), `setImportMapping`, `runDryRun`, `commitImport`,
  `continueImport`; jobs `import.parse`, `import.validate`, `import.commit` registered in
  `src/server/jobs/handlers.ts`, one chunk per call (`done:false` until the last).
- **CSV only** here (`papaparse`, ADR-016; pin exact; explain the install to the human first).
- **Kind `residents`:** row rules reuse the residents schema and normalisation (phone, email,
  name key, ID last 4 kept at parse, Aadhaar refused); commit calls the residents creation
  internals with the job's transaction (no second copy of the rules), one savepoint per row.
- **Env:** `IMPORT_MAX_ROWS`, `IMPORT_MAX_BYTES`, `IMPORT_CHUNK_ROWS` in `env.ts` with bounds
  (the fourth key arrives with XLSX in ticket 02); `.env.example`.
- **Pages:** `/o/[orgSlug]/imports` (list), `/imports/new`, `/imports/[batchId]` (stepper with
  mapping, dry-run counts and row errors, commit, progress poll calling `continueImport`); nav
  section "Imports" (`import.manage`); `forbidden()` guards.
- **Errors and audit:** `BATCH_NOT_VALIDATED` in `errors.ts`; `import_batch.created`,
  `.mapped`, `.commit_started`, `.committed`, `.failed` in `AUDIT_ACTIONS`.
- **Tests (first):** AC2 (upload refusals, key shape), AC4 (the 5-row tracer, nothing written
  by the dry run: count every domain table, `audit_log`, ledger and foreign jobs before/after),
  AC12 (RLS on both tables, foreign batch id → `NOT_FOUND`).

## Notes
- Follow `src/server/residents/documents.ts` for the presigned POST and confirm, and
  `src/server/billing/runs.ts` for a chunked job with a cursor and a kick.
- Shared files: `schema.ts` (append), `drizzle/`, `errors.ts`, `audit/actions.ts`, `env.ts`,
  `.env.example`, `nav-items.ts`, `jobs/handlers.ts`, `files/*` (append `getObject`),
  `.dependency-cruiser.cjs`.
- The confirm step reads the whole object to hash it: bounded by `IMPORT_MAX_BYTES`.
