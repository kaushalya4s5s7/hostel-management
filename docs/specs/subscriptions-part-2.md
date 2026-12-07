---
type: spec
feature: subscriptions-part-2
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/subscriptions-part-2/
adrs: [ADR-005, ADR-008, ADR-010, ADR-011, ADR-016]
requirements: [F17.2, F17.3, N6, N14]
---

# Spec: Subscriptions and support (part 2): organisation export and account closure

## Problem and why now
Part 1 (`docs/specs/subscriptions-and-support.md`) promises that a lapsed organisation "can
still read and export", but there is no export, and an owner who wants to leave has no way
to close the account. PRD FR-17 lists "export and account closure"; its AC says "organisation
export remains available under policy"; PRD §13 asks for portability ("scoped export,
documented account closure and contractual data retention") and for privacy (retention
schedules and deletion workflows). File storage (feature `residents`) now exists.

This is fixed when:
- an owner downloads one archive holding every record of the organisation, also while
  read-only or closed;
- an owner can close the account, change their mind within a stated window, and after the
  window the organisation's files and personal data are gone;
- a test fails whenever a feature adds a tenant table or column without deciding whether it is
  exported and what closure does to it.

## Scope
- **In:**
  - an export registry (every tenant table and column, export and purge rules) with a
    catalogue test;
  - the organisation export: a zip of CSV files, generated to private storage, downloaded
    through a 60 s link;
  - an "Account & data" page for owners;
  - account closure with a retention window, a closed notice, and reopening within the window;
  - purge after the window (files deleted, personal data anonymised), started by a platform
    admin.
- **Out (explicitly):**
  - file bytes in the export (only their metadata; owners download single documents during
    the window): TD101;
  - a background job for the export (it runs in the request, with limits; it moves to the job
    runner later): TD100;
  - automatic purge on a schedule (a platform admin starts it): TD102;
  - emails to members and residents about a closure (feature `communications`): KD101;
  - deleting global user accounts (a person may belong to other organisations): KD100;
  - XLSX or PDF output (feature 10's report exports cover those).

## Behaviour (what, not how)

### The export registry (the design constraint: no feature can forget a table)
- `src/server/export/registry.ts` holds `EXPORT_REGISTRY`: one entry per tenant table, and
  `EXPORT_EXCLUDED`: the tenant tables that are not exported, each with a reason.
- **Modules register their own tables.** Each module keeps its entries in
  `src/server/<module>/export.ts`, and the registry concatenates the lists in one array with
  one line per module. A later feature adds its file and one line at the end of the array
  (billing, payments, ledger, communications, imports). The entry for each table states:
  - `table`: the SQL table name, and `file`: the CSV name in the zip (`residents.csv`);
  - `columns`: the exported columns in order;
  - `omit`: each column that is not exported, with a reason. Secrets and hashes, storage keys
    and idempotency keys are omitted; everything else is exported;
  - `orderBy`: a unique keyset order (normally `id`), so the reads can be paged;
  - `personal`: the columns that hold personal data (names, phone numbers, email addresses,
    emergency contacts, ID last 4, free text a person wrote, file names);
  - `purge`: `{ kind: "anonymise", set: { column: replacement } }`, where every personal
    column gets a replacement (null where the column allows it, else a fixed placeholder that
    passes the column's checks), or `{ kind: "retain", reason }` for append-only or statutory
    records (`audit_log`, `ticket_events`, and later ledger rows and issued invoices).
- **Catalogue test** (`tests/db/export-registry.test.ts`), modelled on
  `tests/support/rls-catalogue.ts`. It reads `pg_catalog`/`information_schema` as admin and
  fails when:
  - a `public` table with an `org_id` column is neither registered nor excluded with a
    non-empty reason;
  - a column of a registered table is neither in `columns` nor in `omit`;
  - an entry names a table or column that does not exist, or names a column twice;
  - a personal column has no replacement under an `anonymise` rule;
  - a `retain` rule has no reason.

  A helper `tablesMissingFromRegistry(client, schema)` carries the check, with a negative test
  on a scratch schema.
- **Today's tables** are all registered:
  - identity: `memberships`, `membership_properties`, `invitations` (omit `token_hash`);
  - audit: `audit_log` (retain);
  - inventory: `properties`, `blocks`, `floors`, `room_types`, `rate_cards`, `rooms`, `beds`;
  - residents: `residents`, `documents` (omit `storage_key`);
  - subscriptions and support: `subscriptions`, `support_cases`, `support_messages`,
    `support_access_grants`;
  - allocation: `stays`;
  - maintenance: `tickets`, `ticket_events` (retain), `tasks`.

  Excluded: `org_exports` ("the export's own bookkeeping and storage keys").
- **Derived files:** an entry may give a `select` instead of a table:
  - `people.csv`: the name and email of every user who holds or held a membership. They are
    read from the global `user` table through the organisation's memberships, inside the same
    `withTenant`.
  - The coverage test applies to tables only.

### Organisation export (F17.2, F17.3)
- **Who:** `org.export`, a new permission for the owner only, classified **read** in
  `PERMISSION_KIND`, so it works in grace, read-only and closed (F17.3). It is never in
  `SUPPORT_VIEW_PERMISSIONS`.
- **Format** (**[added] A100**): one `.zip`, named `<slug>-export-<YYYY-MM-DD>.zip`, holding:
  - `manifest.json`: format version 1, the organisation's name and slug, `generated_at`, the
    requesting user, and per file the columns and the row count;
  - one CSV per registry entry, RFC 4180, UTF-8 with a BOM (so Excel opens it), a header
    row, and these cell rules:
    - timestamps in ISO 8601 UTC, dates as `YYYY-MM-DD`;
    - money as integer paise in its `_paise` column;
    - JSON and array columns as JSON text, booleans as `true`/`false`, null as empty;
    - a cell starting with `=`, `+`, `-`, `@`, tab or CR is prefixed with `'` (ADR-016).
  - **Files:** `documents.csv` lists every file (owner, kind, name, type, size, status,
    uploaded at), not the file itself. ID proofs appear only as `id_doc_type` and the last 4
    characters already stored (N6), never a full number or a storage key.
- **Generation runs in the request, with limits** (**[added] A101**). The billing track's job
  runner is not merged yet; TD100 moves this into it.
  - `requestOrgExport` checks permission, rate and size, then runs three transactions:
    1. Insert an `org_exports` row (`running`) and audit `org_export.requested`.
    2. One **read-only REPEATABLE READ** `withTenant` transaction, so the archive is one
       consistent snapshot. It streams every entry in keyset pages of 5,000 rows into the
       zip. The zip goes straight to storage by multipart upload, so memory stays bounded.
    3. Mark the row `ready` (size, SHA-256, row counts, `ready_at`) and audit
       `org_export.ready`. On any failure instead: abort the upload (no object is left), mark
       the row `failed` with a reason code, and audit `org_export.failed`.
  - **Limits, checked before any work:**
    - one `running` export per organisation (a partial unique index). A second request while
      one runs returns the running export (ADR-008: the retry gets the first result);
    - at most `ORG_EXPORT_MAX_PER_DAY` (5) requests in 24 h → `RATE_LIMITED`;
    - the sum of row counts above `ORG_EXPORT_MAX_ROWS` (500,000) → `TOO_MANY_ROWS` (409),
      with "Contact support" and nothing stored.
  - **Budget:** generation stops at `ORG_EXPORT_BUDGET_SECONDS` (40, below the 60 s platform
    limit) → `failed` / `timeout`.
  - **Stale runs:** a `running` row older than twice the budget (the request was killed) is
    read as `failed`, and the next request marks it so.
- **Download:** `GET /api/org-exports/:exportId?org=<slug>`. A separate path from feature 10's
  `/api/exports/:id` report exports.
  - It calls `getCtx` and then `authorize(org.export)`, and answers 302 to a **60 s presigned
    GET**: `Content-Disposition: attachment` with the file name, `application/zip`, `nosniff`.
  - Each download is audited `org_export.downloaded`.
  - **Every refusal is the same 404:**
    - signed out, or without `org`;
    - a non-owner member or a support operator;
    - another organisation's export;
    - an export that is running or failed;
    - an export older than `ORG_EXPORT_KEEP_DAYS` (7);
    - a purged organisation.
  - Expired export objects are deleted when the owner next requests an export, and at purge
    (TD103).
- **Storage:** `FileStorage` gains `writeObject(key, contentType)` and `deleteObjects(keys)`:
  - `writeObject` returns a writer with `write`, `finish` and `abort`. The S3 backend uses
    multipart upload in 8 MB parts; the local backend writes a file.
  - `deleteObjects` deletes a batch of keys; a missing key is not an error.
  - Keys stay `org/<orgId>/<uuid>`.
  - Infra: the Amplify compute role needs `s3:DeleteObject` and `s3:AbortMultipartUpload` on
    the bucket.

### Account closure (F17.2) (**[added] A102**)
- **Who:** `org.close`, a new permission for the owner only, classified **read**. "Read" in
  `PERMISSION_KIND` means "allowed while read-only or closed", as for `support.open`: closing
  and reopening change only the organisation's lifecycle, never its records, and reopening
  must work while closed.
- **`requestClosure({ confirmSlug, reason? })`:**
  - `confirmSlug` must equal the organisation's slug, else `VALIDATION_FAILED` on that field;
    `reason` has at most 500 characters.
  - Errors:
    - the demo organisation → `FORBIDDEN` (**[added] A104**);
    - already closed → `INVALID_TRANSITION`.
  - It is allowed from trialing, active, grace and read_only, so a lapsed owner can leave.
  - **In one transaction**, with the subscription row locked:
    - the stored status becomes `closed`, keeping `status_before_closure`;
    - `closed_at = now`, `closed_by`, and `purge_after = closed_at + CLOSURE_RETENTION_DAYS`
      (30);
    - every active support access grant is revoked;
    - every pending invitation is revoked;
    - one audit row, `org.closed`: the reason, the purge date, and the counts of revoked
      grants and invitations.
- **While closed (until purge):**
  - **Owners:** read every page and record, export, open support cases, and reopen. Every
    write → `ORG_READ_ONLY`, with a closed-specific message.
  - **Other staff** (admin, warden, accountant, maintenance): their memberships are untouched,
    so reopening restores them. `resolveCtx` admits only owner memberships of a closed
    organisation, so the others get `NOT_FOUND` at their next request (pages, actions,
    document and photo routes). Sessions are not ended, because they may serve other
    organisations. The `/orgs` picker shows the organisation as "Closed" without a link.
  - **Support operators:** grants were revoked, so 404. A support context is also refused for
    a closed organisation (defence in depth).
  - **Residents:** the portal stays readable (their profile, documents, stays, tickets), so
    their records are not held hostage. Writes → `ORG_READ_ONLY`.
  - **Notices:** the management shell (owners) and the portal show a notice with
    `role="status"`: "<Org> was closed on <date>. Its data will be deleted on <purge date>."
    Owners also see "Reopen".
  - **Platform:**
    - `changePlan`, `extendTrial`, `recordRenewal` and `setSubscriptionStatus` →
      `INVALID_TRANSITION` (`changePlan` gains this check);
    - the console lists the organisation as closed, with the purge date.
- **`reopenOrganisation()`** (`org.close`):
  - Allowed while `now < purge_after`. It restores `status_before_closure` and clears the
    closure columns.
  - Dates are untouched, so the effective status is recomputed: a trial that ended meanwhile
    comes back in grace or read_only.
  - Revoked grants and invitations stay revoked.
  - Audited `org.reopened`.
  - At or after `purge_after` → `INVALID_TRANSITION`.

### Purge after the retention window (**[added] A103**)
- **`purgeOrganisation({ orgId, confirmSlug })`:**
  - Needs `platform.manage` (platform admin, TOTP), from the platform console's
    organisation actions.
  - Allowed only when closed and `now ≥ purge_after`; otherwise `INVALID_TRANSITION`.
  - The demo organisation → `FORBIDDEN`; a wrong `confirmSlug` → `VALIDATION_FAILED`.
- **Order, safe to retry:**
  1. Delete every stored object of the organisation from storage: all `documents` (resident
     documents, ticket photos, pending uploads) and all `org_exports`, in batches of 1,000.
  2. Then one `withTenant` transaction, with the subscription locked:
     - apply every registry `anonymise` rule (an UPDATE per table on its personal columns);
     - mark `documents` and `org_exports` `purged`;
     - revoke every membership;
     - revoke pending invitations and replace their emails;
     - replace the organisation's name with "Deleted organisation" and its slug with
       `deleted-<first 12 hex of id>`, which frees the old slug;
     - set `subscriptions.purged_at`;
     - one audit row, `org.purged`.

  A crash between 1 and 2 leaves a closed organisation whose files are gone; the retry
  finishes the job.
- **Retained, on purpose:**
  - append-only records (`audit_log`, `ticket_events`; later ledger rows and issued invoices,
    whose statutory retention outlives the window). The registry says why, row by row, and
    KD100 records the free text they keep;
  - non-personal operational rows (properties, beds, stays: ids, dates, amounts);
  - global user accounts (KD100).
- **After purge:** everyone (owner, staff, residents, operators) gets 404. The platform console
  shows "Deleted on <date>".

### Screens (app-redesign design system: `PageHeader`, 20 px panels, pills, tokens; 320 px, keyboard)
- **`/o/[orgSlug]/account`, "Account & data":**
  - For owners only. Other staff get `forbidden()`; a support context gets 404. It is reached
    from the user menu ("Account & data") next to "Support access".
  - **Panel "Export your data":**
    - what is included (every record, as CSV; files listed, not included) and how long a
      download stays available;
    - "Prepare export" (primary). While pending, the button is disabled and reads "Preparing…
      this can take up to a minute";
    - a list of the latest exports: requested, status as text, size, rows, and "Download"
      while available;
    - errors inline: rate limit, too large (with a support link), failure.
  - **Panel "Close organisation"** (destructive styling, never colour alone):
    - what happens (staff lose access, residents keep read access, the data is deleted on the
      date shown, reopen until then) and a suggestion to export first;
    - a dialog that asks for the slug, an optional reason and an acknowledgement checkbox. The
      submit stays disabled until the slug matches.
  - **When closed:** the notice and a "Reopen organisation" button.
- **Platform console:** the closed status and purge date in the list, and a "Delete data"
  action in the organisation dialog (shown when due), confirmed by typing the slug.

## Acceptance criteria
- AC1: (registry) `tablesMissingFromRegistry` returns nothing for today's schema.
  - On a scratch schema, it reports each of these: a new table with `org_id` that is neither
    registered nor excluded; a new column that is neither exported nor omitted; an entry whose
    table or column doesn't exist; a personal column without a replacement; a `retain` rule
    without a reason.
  - Every tenant table of today is registered, except `org_exports` (excluded with a reason).
- AC2: (export content) Organisations A and B have rows in every registered table, including
  a cell `=HYPERLINK(...)` and a non-ASCII name. A's export, unzipped, holds:
  - `manifest.json` and one CSV per entry;
  - row counts that equal A's rows per table (and the manifest's), and no value of B;
  - no omitted column (`token_hash`, `storage_key`, idempotency keys) and no file bytes;
  - formula cells escaped, a UTF-8 BOM, and ISO 8601 timestamps.
- AC3: (request, permissions, limits) `requestOrgExport` by the owner returns a `ready` export,
  audited `org_export.requested` and `org_export.ready`.
  - Admin, warden, accountant or maintenance → `FORBIDDEN`; a support context → `FORBIDDEN`.
  - In grace, read_only and closed it succeeds, never `ORG_READ_ONLY`.
  - A second request while one runs returns the same export id.
  - Request number `ORG_EXPORT_MAX_PER_DAY + 1` within 24 h → `RATE_LIMITED`.
  - Rows above `ORG_EXPORT_MAX_ROWS` (lowered in the test) → `TOO_MANY_ROWS` and no object.
  - An injected budget overrun → `failed` (`timeout`), no object left in storage, audited.
  - A `running` row older than twice the budget doesn't block a new request.
- AC4: (download) `GET /api/org-exports/:id?org=<slug>` as the owner → 302 to a presigned URL
  with a 60 s expiry, served as an attachment `application/zip`, audited
  `org_export.downloaded`.
  - These each get the same 404: signed out, missing `org`, admin, support operator, another
    organisation's export id (with own or other slug), running, failed, older than
    `ORG_EXPORT_KEEP_DAYS` (fake clock, exact boundary), and after purge.
- AC5: (closure) `requestClosure` by the owner with the right slug sets `closed`, `closed_at`,
  `purge_after = closed_at + CLOSURE_RETENTION_DAYS` and `status_before_closure`. It revokes
  every active support grant and pending invitation and writes one `org.closed` row, all in
  one transaction.
  - It works from trialing, active, grace and read_only.
  - Wrong slug → `VALIDATION_FAILED`, nothing changes; a non-owner → `FORBIDDEN`; the demo
    organisation → `FORBIDDEN`; already closed → `INVALID_TRANSITION`.
- AC6: (closed organisation) After closure:
  - the owner's reads and export succeed, and every write action of the read-only sweep →
    `ORG_READ_ONLY` with no row changed;
  - an admin, warden, accountant and maintenance member, each with an existing session, get
    `NOT_FOUND` from `getCtx`/`getPageCtx`, a server action and the document route;
  - `/orgs` lists the organisation as closed without a link;
  - a support operator gets 404 (with a grant made before closure);
  - a resident's portal reads succeed and a resident write → `ORG_READ_ONLY`;
  - the notice renders for owners and residents;
  - platform `changePlan`, `extendTrial`, `recordRenewal` and `setSubscriptionStatus` →
    `INVALID_TRANSITION`.
- AC7: (reopen) On a fake clock:
  - `reopenOrganisation` one second before `purge_after` restores `status_before_closure`;
    staff get access back; grants and invitations stay revoked; audited `org.reopened`;
  - a trial that ended while closed comes back as grace or read_only by its dates;
  - at exactly `purge_after` → `INVALID_TRANSITION`;
  - a non-owner → `FORBIDDEN`.
- AC8: (purge) `purgeOrganisation`:
  - Refused cases:
    - not closed, or before `purge_after` → `INVALID_TRANSITION`;
    - an owner or a support operator → `FORBIDDEN`;
    - the demo organisation → `FORBIDDEN`;
    - a wrong slug → `VALIDATION_FAILED`.
  - After purge:
    - every stored object of the organisation is gone from storage;
    - letter-only canary values seeded in every personal column (name, phone, email,
      emergency contact, notes, file names, ticket text, invitation email) appear in no
      tenant table except those registered `retain`;
    - every membership is revoked; the old slug is free for a new sign-up;
    - the owner, staff, resident and operator get 404;
    - organisation B is byte-for-byte unchanged;
    - one `org.purged` audit row.
  - A purge interrupted after the file step completes on retry.
- AC9: (permissions, isolation, audit, config)
  - `org.export` and `org.close` are in `PERMISSIONS`, `PERMISSION_KIND` (read) and doc 03
    §3.5 (`authorize.test.ts` passes); neither is in `SUPPORT_VIEW_PERMISSIONS`.
  - Every new server action is in `SERVER_ACTIONS` with its cross-organisation case
    (`NOT_FOUND`, nothing changes). Every new audit action is in `AUDIT_CASES` and is written
    once.
  - `org_exports` passes the RLS catalogue.
  - The new env keys validate with their defaults (`env.test.ts`).

## Edge cases and failure modes
- **Concurrent export requests:** the partial unique index on `running` lets one win; the
  loser returns the winner's row (mapped outside the failed transaction, R58).
- **Export during closure:** allowed. Closure doesn't cancel a running export.
- **Closure racing a write:** a write already past `authorize()` commits; the next request
  sees `closed` (the part 1 rule "judged at authorize time").
- **Closure racing a platform action:** both lock the subscription row, so the order is total.
  A renewal after closure → `INVALID_TRANSITION`.
- **Reopen at the boundary:** decided by the Clock in the transaction; purge and reopen lock
  the same row, so at most one of them wins.
- **Purge partial failure:** file deletion is idempotent and comes first; the transaction is
  all or nothing.
- **Purge with many files:** batches of 1,000 deletes. 20,000 residents × 3 files means 60
  calls, inside the budget.
- **Several owners:** any owner can close or reopen; each act is audited with its actor.
- **A staff user who is also an owner of the same organisation:** the owner membership is the
  one admitted.
- **Large organisations:** above `ORG_EXPORT_MAX_ROWS` the export is refused rather than cut
  short (an incomplete archive is worse than none). Support can raise the limit, and TD100 is
  the path beyond it.
- **A sole connection held for up to 40 s** (pool of 3): one running export per organisation
  and the daily cap bound it.

## Non-functional
- **Budgets:** an export of 50,000 rows completes in under 10 s locally. The export's
  transaction is read-only and never blocks writers. `getCtx` keeps its query count, because
  the closure columns are read in the existing subscription join.
- **Env** (`src/server/env.ts`, README config table, doc 09 §9.5):

  | Key | Default |
  |---|---|
  | `ORG_EXPORT_MAX_ROWS` | 500000 |
  | `ORG_EXPORT_BUDGET_SECONDS` | 40 (5–50) |
  | `ORG_EXPORT_MAX_PER_DAY` | 5 |
  | `ORG_EXPORT_KEEP_DAYS` | 7 |
  | `CLOSURE_RETENTION_DAYS` | 30 (7–365) |

- **Observability:** each export logs a structured line with the reason code (`export.ready`
  / `export.failed`): rows, bytes, milliseconds, never cell values.
- **Accessibility:** status as text, the dialog keyboard-operable with focus returned, notices
  with `role="status"`, 320 px.

## Decisions
- **ADR placeholder `ADR-024`: "Organisation export registry; closure = retention window,
  then purge by anonymisation":**
  - Every tenant table and column is classified once, in its module, for both export and
    purge.
  - Purge anonymises personal columns and deletes files, and keeps append-only and statutory
    records, because invariants 2, 3 and 6 forbid deleting them and financial records have a
    legal retention period.
  - Hard deletion by a database-owner script was rejected: it would bypass RLS and
    append-only triggers.
- **ADR-016 amendment:** `fflate` (MIT, no dependencies) writes the zip and unzips it in
  tests. The CSV encoder is a small pure function in `src/lib/csv.ts`; Papa Parse stays for
  import parsing.
- **Export inline, not as a job (TD100):** it keeps this track independent of the billing
  track's job runner. The service is one function, `generateOrgExport(exportId, deps)`, so a
  job handler can call it unchanged once `jobs` exists.
- **Register ids:** A100–A105 in doc 01 §1.6 (A105: `org.export`/`org.close` are owner
  permissions classified read). Debt TD100–TD103 and KD100–KD101.
