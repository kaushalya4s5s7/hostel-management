# Progress: subscriptions-part-2

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

Reserved slots (docs/plans/PARALLEL.md):
- migrations 0045–0050;
- debt TD100–TD109 / KD100–KD109;
- doc 01 §1.6 A100–A109;
- ADR placeholder `ADR-S1`.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec (part 2: organisation export, account closure, purge) drafted from PRD FR-17 / §13 (doc 01 F17.2, F17.3, N6, N14); 4 tickets; runs beside the `billing` and `communications` part 1 tracks; export inline with limits (no dependency on billing's job runner, TD100); awaiting approval |
| 2026-12-07 | 01 | Export registry (`src/server/export/{types,registry,generate}.ts`, per-module `export.ts` files), catalogue check (`tests/support/export-catalogue.ts`, `tests/db/export-registry.test.ts`), CSV encoder (`src/lib/csv.ts`), `FileStorage.writeObject`/`deleteObjects` (local and S3 multipart), `withTenant` options `{ readOnly, isolation }`, archive writer with keyset paging, budget and SHA-256, `fflate@0.8.3` added (ADR-016 amendment, see ADR-S1 below). Decisions: `manifest.json` is the last zip entry so it can state exact row counts; timestamps and dates are formatted in SQL (`to_char`), so the CSV never depends on the driver's date parsing; a negative amount is not formula-escaped (`-500` stays a number); the keyset order is checked against a unique index by the catalogue test. Gotcha: node-postgres returns `name[]` as text, cast `attname::text` in catalogue queries. Shared seed for ticket 04: `tests/support/org-data.ts` (a row in every table, letter canaries) |
| 2026-12-07 | 02 | `org_exports` (migrations 0045 generated, 0046 custom RLS; `app_rw` has no DELETE), permission `org.export` (owner, read), `TOO_MANY_ROWS` (409), env `ORG_EXPORT_MAX_ROWS` / `_BUDGET_SECONDS` / `_MAX_PER_DAY` / `_KEEP_DAYS`, service `src/server/export/service.ts` (`requestOrgExport`, `generateOrgExport`, `listOrgExports`, `exportDownload`), route `GET /api/org-exports/:id?org=<slug>`, page `/o/[orgSlug]/account` (export panel), "Account & data" in the user menu, sweep cases and audit cases. Decisions: an archive is downloadable until `ready_at + keep days`, exclusive (at exactly 7 days it is a 404); an archive whose object was deleted (expired) is marked `purged` with `failure_reason = 'expired'`; a stale run's multipart upload is not aborted (a bucket lifecycle rule for incomplete uploads is the backstop: TD103); request returns `failed` as a normal result (reason code), only limits throw. Gotcha: `src/server/env.test.ts` is NOT committed on this branch: its `.env.example` test fails until the coordinator adds the new keys (builders may not touch `.env.example`); the working-tree change is a 4-line (later 5) addition to the defaults object, listed in the final report |
