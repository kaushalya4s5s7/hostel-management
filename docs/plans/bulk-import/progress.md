# Progress: bulk-import

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | 01 | Tracer built end to end: tables `import_batches` and `import_rows` (migrations 0074 tables, 0075 RLS, `commit_started_at` and a `norm` column on rows added to the ticket's list), `FileStorage.getObject`, module `src/server/imports/` (upload, parse job, mapping, dry run, commit, continue, reads), kind `residents` through the form's own schema (`insertResident` extracted from `createResident`), pages Imports / New / Batch with the poll, nav section, export registry entries (done now because the registry test fails on any new tenant table), audit cases and server-action sweep entries. Decisions: ID number masked at parse by header name (and again at mapping) with an `AADHAAR:` marker so a 12-digit number is refused without being kept; parse stages all rows in one job call in `IMPORT_CHUNK_ROWS` inserts; reads use `authorizeImportRead` (write permission with the read-only status left out) so lists work in a read-only organisation; `import_batch.reviewed`/`.cancelled` audit actions arrive with ticket 02. Gotchas: `inList` for `in (...)` (drizzle spreads arrays); the isolation sweep needs `limits` in deps (env is not loaded in tests); `env.test.ts` and its `.env.example` scan fail until the coordinator adds the four `IMPORT_*` keys (R65). |
