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
