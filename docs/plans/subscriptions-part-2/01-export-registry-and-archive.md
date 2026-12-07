---
type: ticket
id: subscriptions-part-2-01
feature: subscriptions-part-2
status: ready-for-agent
spec: docs/specs/subscriptions-part-2.md
depends_on: []
acs: [AC1, AC2]
---

# 01 Export registry, catalogue test, and the archive writer (F17.2)

The tracer bullet: one organisation's records become one zip in storage, and a test fails when
a tenant table or column is unclassified. No schema change, page or action yet.

## Steps
- **Registry** (`src/server/export/registry.ts`, types in `src/server/export/types.ts`):
  - `ExportEntry` holds table or select, file, columns, omit (with reasons), orderBy, personal,
    and purge (`anonymise` with replacements, or `retain` with a reason).
  - `EXPORT_EXCLUDED`: a table name → its reason.
  - Per-module entry files, concatenated in `EXPORT_REGISTRY` one line per module, with a
    comment "append your module's line at the end":
    - `src/server/identity/export.ts`: memberships, membership_properties, invitations
      (omit `token_hash`), and `people.csv` (a select);
    - `src/server/audit/export.ts`: audit_log, retain;
    - `src/server/inventory/export.ts`;
    - `src/server/residents/export.ts`: residents, documents (omit `storage_key`);
    - `src/server/subscriptions/export.ts`: subscriptions;
    - `src/server/support/export.ts`;
    - `src/server/allocation/export.ts`: stays;
    - `src/server/maintenance/export.ts`: tickets, ticket_events (retain), tasks.
  - Decide each column with the rule in the spec: secrets, hashes, storage keys and
    idempotency keys are omitted; personal columns are marked.
- **Catalogue check** (`tests/support/export-catalogue.ts`):
  - `tablesMissingFromRegistry(client, schema, registry, excluded)` returns a sorted list of
    problems, built like `rls-catalogue.ts`;
  - `tests/db/export-registry.test.ts`: today's schema is clean, and on a scratch schema each
    failure kind of AC1 is reported.
- **CSV** (`src/lib/csv.ts`, pure): RFC 4180 quoting, the formula escape (ADR-016), and the
  value formatting of the spec (ISO timestamps, JSON, booleans, null). Unit test next to it.
- **Storage:** `writeObject(key, contentType)` and `deleteObjects(keys)` in
  `src/server/files/types.ts`, `s3.ts` and `local.ts`:
  - S3: manual multipart upload with `@aws-sdk/client-s3`, 8 MB parts, abort on error;
    `DeleteObjects` in batches of 1,000;
  - local: write a file and delete files;
  - extend `src/server/files/storage.test.ts`.
- **Generator** (`src/server/export/generate.ts`):
  - `writeOrgArchive(tx, orgId, writer, { budgetMs, clock })` streams `manifest.json` plus one
    CSV per entry into a zip (`fflate` streaming `Zip` + `ZipDeflate`), reading in keyset
    pages of 5,000 rows;
  - it returns the row counts per file;
  - it throws a typed `ExportTimeout` when the budget is spent.
  - Add `fflate` (pinned exact version, like the other dependencies) after the human confirms
    (question in the spec's Decisions).
- **`withTenant` option:** `withTenant(scope, fn, database, { readOnly: true, isolation:
  "repeatable read" })` passes Drizzle's transaction config. `src/server/db/tenant.ts` is the
  only file changed there; extend `tests/db/tenant.test.ts` for the option.
- **Tests:** AC2 in `tests/db/org-export.test.ts`. Seed organisations A and B through the
  existing helpers (`tests/support/inventory.ts`, `allocation.ts`, `maintenance.ts`), write to
  the local backend, unzip with `fflate`, and compare with counts read as admin.

## Notes
- No migration in this ticket.
- Use letter-only canary strings in fixtures (R51).
- Shared files touched: `src/server/files/*`, `src/server/db/tenant.ts`, `package.json` /
  `pnpm-lock.yaml`.
