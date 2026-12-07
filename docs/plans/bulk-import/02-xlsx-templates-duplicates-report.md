---
type: ticket
id: bulk-import-02
feature: bulk-import
status: ready-for-agent
spec: docs/specs/bulk-import.md
depends_on: [bulk-import-01]
acs: [AC1, AC3, AC5, AC6, AC7]
---

# 02 XLSX, templates, duplicate review, idempotent retries and the import report

Makes the tracer usable on real migration files: Excel in, templates out, possible duplicates
decided per row, the same file never imported twice, and a report of every row.

## Steps
- **XLSX** (`exceljs`, ADR-016; pin exact; explain the install first): the first sheet, cell
  values as text, formula cells by cached value, date cells as calendar dates; before parsing,
  read the zip central directory with `fflate` and refuse a total uncompressed size above
  `IMPORT_MAX_UNCOMPRESSED_BYTES` (new env key) → `UPLOAD_MISMATCH`, object deleted. Headers
  capped at 100, cells at 1,000 characters.
- **Templates:** `GET /api/import-templates/:kind?format=csv|xlsx&org=` built from one field
  table per kind (the same table drives the mapping proposal and the row rules), with the
  example row (recognised and skipped) and the XLSX Notes sheet; 404 for every refusal.
- **Mapping proposal:** header ↔ field match ignoring case, spaces and punctuation.
- **Duplicates:** the dry run calls `findDuplicates` in batches (one query per chunk: phones,
  emails and name keys of the chunk) and checks earlier rows of the file; `duplicate` rows carry
  candidates (id, name, masked phone, status) or the earlier row number;
  `setRowResolutions` (`skip`/`create`, per row or `{all}`) audited `import_batch.reviewed`;
  commit audits `create` as `resident.duplicate_confirmed`.
- **Idempotency:** the hash rule (existing batch returned, `existing: true`, new one
  cancelled); `cancelImport` (deletes the file, audited `import_batch.cancelled`); commit
  dedup key `import:commit:<batchId>`; rows skipped by `target_id` on resume; the file deleted
  at `committed`.
- **Report:** `GET /api/import-batches/:batchId/report?org=` (CSV, BOM, RFC 4180, formula
  escaping like the organisation export's writer; the same 404 for every refusal).
- **Review screen:** filter by outcome, duplicates with their candidates and a resolution
  control, "Skip all duplicates", "Download report", "Cancel import".
- **Tests (first):** AC1, AC3 (CSV and XLSX fixtures generated in the test with `exceljs`, not
  committed binaries), AC5 (same bytes twice, other kind, after cancel; double commit; a chunk
  that throws), AC6 (`IMPORT_CHUNK_ROWS` = 2; a bed code or resident created between dry run and
  commit isolates only its row; report escaping), AC7 (candidates only from this organisation).

## Notes
- Reuse the export's CSV cell writer (`src/server/export/`) for escaping rather than a copy.
- `exceljs` must stay server-only; check `pnpm build` and add it to `serverExternalPackages`
  only if the build needs it (as billing-06 found for React-PDF).
