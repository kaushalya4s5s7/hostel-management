# Retro inbox: maintenance track

## Entries

### R?: A generated migration can order a foreign key before the unique key it references
drizzle-kit emitted `tasks_ticket_fk` before the `ALTER TABLE tickets ADD CONSTRAINT ... UNIQUE` it needs, so the migration failed on a fresh database (42830). Fix: after generating a migration that adds both a unique key and a foreign key to it, read the SQL order and move the unique constraint first; the first test run on an empty database shows it.

### R?: Column-level INSERT grants break ORM inserts
`ticket_events` follows the `audit_log` pattern (INSERT only on named columns), but drizzle names `id` and `created_at` as `default` in its column list, so the insert is refused (42501). Fix: append-only tables with column grants are written with raw SQL, as `recordAudit` does.

### R?: Multi-line JSX defeats string-anchored scripted edits after Prettier
A scripted replace anchored on a one-line `<form ...>` silently did nothing once Prettier had wrapped it. Fix: assert that every replacement anchor exists (fail loudly), and grep the result.
