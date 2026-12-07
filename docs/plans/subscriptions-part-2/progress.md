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
| 2026-12-07 | 03 | Closure columns on `subscriptions` (migration 0047, check: `closed` iff the closure is recorded), permission `org.close` (owner, read), `CLOSURE_RETENTION_DAYS`, `requestClosure` / `reopenOrganisation` (`src/server/subscriptions/closure.ts`), ctx (closed organisations admit only owner memberships; support ctx refused), closed-specific `ORG_READ_ONLY` message, `changePlan` refused when closed, `/orgs` shows "Closed" without a link for staff, `ClosedNotice` in the owner shell and the portal, closure and reopen panels on Account & data, console shows the purge date, audit `org.closed` / `org.reopened`. Decisions: only live (unexpired, unrevoked) grants are counted and revoked; `statusBeforeClosure` is the stored status (dates are untouched); a support operator is not a member, so the subscription row is invisible to the ctx query (own-row policy): the closed check for a support ctx is one extra `withTenant` read, on that rare path only. Found and fixed: `getOwnResident` / `ownResidentId` asked for `resident.manage` (a write), so a read-only or closed organisation broke the resident's portal home; they now ask for `resident.view` (retro entry R-subs2-1). The shared write list of the read-only sweep moved to `tests/support/write-actions.ts` (used by `read-only.test.ts` and `closure.test.ts`). `setSubscription` (test helper) now fills the closure columns for `closed` |
| 2026-12-07 | 04 | `subscriptions.purged_at` and `documents.status = 'purged'` (migration 0048), `purgeOrganisation` (`src/server/platform/purge.ts`, `platform.manage`): lists the stored keys of documents and exports inside `withTenant`, deletes them in batches of 1,000, then one transaction (subscription locked first) revokes pending invitations, applies every registry `anonymise` rule, marks documents and exports `purged`, revokes memberships, renames the organisation (`Deleted organisation`, `deleted-<12 hex>`), sets `purged_at` and audits `org.purged`; a finished purge returns `purged: false` on a retry; `afterFiles` is a test-only hook to interrupt between the two steps. Console: "Delete data" in the organisation dialog (shown when due, slug typed), "Deleted on <date>" in the list. Tests: `tests/db/purge.test.ts` (canaries in every personal column; the scan caught two seed values that sat in non-personal key columns, so the seed now keeps keys apart from canaries), sweep and audit entries, docs (ARCHITECTURE, README, doc 01 A100–A105, doc 03, doc 04, GLOSSARY, tech debt TD100–TD103 and KD100–KD101). No new column grant was needed (0049 not used). Coordinator, at merge: register B's and N's tables in `EXPORT_REGISTRY` / `EXPORT_EXCLUDED` (each needs its `src/server/<module>/export.ts` and one line in `registry.ts`; the catalogue test names every missing table and column), add the five new env keys to `.env.example` and the `env.test.ts` defaults (see the final report), and grant `s3:DeleteObject` and `s3:AbortMultipartUpload` on the documents bucket to `hostel-amplify-compute` |

## ADR-S1 (draft, for the coordinator to number): Organisation export registry; closure is a retention window, then purge by anonymisation

- **Status:** Proposed (2026-12-07, subscriptions part 2)
- **Derived from:** doc 01 F17.2, F17.3, N6, A100–A105; PRD FR-17 ("export and account closure") and §13
  (portability, retention schedules and deletion workflows).
- **Context:** an owner needs to take every record with them and to leave. Deleting an organisation
  outright conflicts with invariants 2, 3 and 6 (ledger rows, issued invoices and audit rows are never
  updated or deleted) and with the statutory retention of financial records. The platform must also
  stop a later feature from forgetting a table: export and deletion both need a complete list.
- **Decision:**
  - Every tenant table is classified once, in its own module (`src/server/<module>/export.ts`), and
    `src/server/export/registry.ts` concatenates the lists. An entry names the exported columns, the
    omitted ones with a reason (secrets, hashes, storage keys, idempotency keys), the unique key order
    for paging, the personal columns, and a purge rule: `anonymise` (a replacement for each personal
    column) or `retain` (with the reason). `tests/db/export-registry.test.ts` fails when a tenant table
    or column is unclassified.
  - Closure is a state of the subscription (`closed`, with `closed_at`, `purge_after`,
    `status_before_closure`): read-only for the owner and residents, unreachable for other staff and
    support, reversible until `purge_after` (`CLOSURE_RETENTION_DAYS`, 30).
  - Purge, started by a platform admin, deletes the stored files, anonymises personal columns through
    the registry, revokes memberships, renames the organisation and keeps append-only and statutory
    records. It runs as `app_rw` inside `withTenant`, in two retry-safe steps (files, then one
    transaction).
- **Alternatives:** hard deletion by a database-owner script (bypasses RLS and the append-only
  triggers; rejected); a deletion list kept apart from the export list (two lists drift; rejected); a
  background job for the export (the job runner is another track's, TD100).
- **Consequences:** a feature that adds a tenant table adds one entry file and one line; purge needs
  no change for it. Free text in retained tables may still name a person (KD100).

## ADR-016 amendment (draft): `fflate` for the organisation export's zip

- **Context:** ADR-016 names React-PDF, ExcelJS and Papa Parse. The export streams a zip of CSV files
  to storage and the tests unzip it.
- **Decision:** add `fflate` 0.8.3 (MIT, no dependencies) for the streaming zip (`Zip`, `ZipDeflate`) and
  the test-side unzip. The CSV encoder is a small pure function (`src/lib/csv.ts`), with the formula
  escape ADR-016 asks for; Papa Parse remains for parsing imports.
- **Consequences:** one small pure-JS dependency in the SSR function; memory stays bounded by one
  page of 5,000 rows and one zip chunk.
