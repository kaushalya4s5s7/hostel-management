---
type: ticket
id: bulk-import-05
feature: bulk-import
status: ready-for-agent
spec: docs/specs/bulk-import.md
depends_on: [bulk-import-03, bulk-import-04]
acs: [AC11, AC13, AC14, AC15, AC16, AC17]
---

# 05 Permissions, read-only, audit sweep, export registry, demo and docs (part 1 done)

Closes part 1: every role and refusal tested, the tables classified for export and purge, demo
data made through the real pipeline, and the docs updated.

## Steps
- **Permissions** (`tests/db/import-permissions.test.ts`): every role × every import action and
  route (AC11), nothing written on a refusal, scope miss `NOT_FOUND`, support operator refused.
- **Read-only** (AC13): append the import actions to `read-only.test.ts` (with the import tables
  in its row counts); a commit job stops `failed` with `ORG_READ_ONLY` and resumes after
  renewal.
- **Audit sweep** (AC14): the cases of every new action, audit action and table in
  `isolation-and-audit.test.ts`; RLS catalogue check of the two tables.
- **Export registry** (AC15): `src/server/imports/export.ts` (batch metadata and row outcomes
  exported; `storage_key` and `data` omitted with reasons; `data` anonymised to `{}` at purge)
  and one line in `registry.ts`; purge deletes batch files still stored.
- **Limits** (AC16): a 20,000-row generated file dry-runs with one lookup query per rule per
  chunk (count queries in the test) and commits through `runJobs` calls within budget.
- **Demo** (AC17): `seedDemoImports` (bundled small sample CSVs in `src/server/imports/demo/`),
  called from `scripts/seed-demo.ts`; idempotent by file hash.
- **Docs:** ARCHITECTURE rows and "where do I change" rows; README feature bullet, config rows
  for the four keys and the demo note; GLOSSARY (Import row, Cutover date); doc 01 A160–A164;
  doc 03 import rows, the two routes and the codes (`TOTALS_MISMATCH`, `FILE_ALREADY_IMPORTED`
  dropped); doc 04 tables and the import flow as built; doc 09 §9.5 keys; tech-debt TD160–TD162;
  `permissions.ts` comment ("balances" enforced in `src/server/imports/`).

## Notes
- Shared files: `tests/db/isolation-and-audit.test.ts`, `tests/db/read-only.test.ts`,
  `src/server/export/registry.ts`, `scripts/seed-demo.ts`, README, ARCHITECTURE, GLOSSARY,
  doc 01/03/04/09, `docs/tech-debt.md`. Append only, inside the feature's block.
