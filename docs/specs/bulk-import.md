---
type: spec
feature: bulk-import
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/bulk-import/
adrs: [ADR-005, ADR-006, ADR-008, ADR-010, ADR-011, ADR-016, ADR-023, ADR-024]
requirements: [F5.1, F5.2, F5.3, F5.4, N1, N2, N4, N5, N6, N7, N8]
---

# Spec: Bulk import

## Problem and why now
An operator who moves to us has a spreadsheet of rooms and beds, a register of residents and a
list of who owes what. Typing 300 residents into the form is a day of work and a source of
typos and duplicates. PRD FR-05 asks for CSV/Excel templates, mapping, preview, validation,
duplicate resolution, an import report and balance confirmation, with "dry run writes nothing;
repeat batch idempotent; opening balance provenance required" and the acceptance criteria
"invalid rows isolated; imported totals match approved source; retry avoids duplicates".
Every building block exists now: private storage (residents), the job runner and outbox
(billing-01), the duplicate review (residents), quotas (subscriptions), invoices and the
append-only ledger core (billing).

This is fixed when an owner can upload the operator's rooms-and-beds sheet and resident
register, see every bad row with its reason before anything is written, decide each possible
duplicate, commit the good rows, upload the same file again without creating anything twice,
and an accountant can load opening dues whose total equals the total they confirmed from the
old system.

**Split.** Part 1 (tickets 01–05) ships inventory, residents and opening dues: it needs only
features that are built. Part 2 (ticket 06) adds current occupancy, deposits already held and
advance credits: these need payments (feature 6) to record money received before the cutover.

## Scope
- **In (part 1):**
  - import kinds `inventory` (room types, rooms and beds of one existing property), `residents`
    (profiles) and `opening_balances` (opening dues per resident);
  - templates per kind in CSV and XLSX;
  - upload (presigned POST to private storage) → column mapping → dry run → review (row errors,
    duplicates with a resolution per row) → confirm (control totals and provenance for opening
    balances) → commit in chunks by the job runner → import report (CSV);
  - idempotent batches (file hash), resumable commits, rows isolated when invalid;
  - the Imports section, permissions, isolation, audit, read-only organisations, the export
    registry and demo data.
- **In (part 2, after feature 6):** kind `occupancy` (a checked-in stay on a bed from a cutover
  date), deposits already held, and advance credits as negative opening balances.
- **Out (explicitly):**
  - creating properties from a file: properties carry policies (billing day, hold hours, late
    fee, time zone) and organisations have few of them; they are created in the app (TD160);
  - importing staff members, invoices of past periods, payments history, documents or photos;
  - updating existing records from a file ("upsert"): an import only creates (TD161);
  - other encodings than UTF-8, other formats than `.csv` and `.xlsx`, several sheets per file
    (the first sheet is read);
  - scheduled or API imports; undoing a committed batch (corrections use the normal screens:
    archive a bed, void an opening balance invoice);
  - Playwright tests (standing rule; the release feature drives the live app).

## Behaviour (what, not how)
**Words** (GLOSSARY; this feature adds two):
- *Import batch*, *Dry run*, *Opening balance* as in the glossary.
- An *import row* is one data row of a batch's file, with its values, errors, resolution and
  the record it created.
- The *cutover date* of a batch is the date the old system's figures are as of (opening
  balances, part 2 occupancy).

**Permissions** (doc 03 §3.5; no new permission):

| Who | `import.manage` | Kinds they may import | Also needs, per kind (checked per batch) |
|---|---|---|---|
| owner, admin | ● | all | `inventory.manage` (inventory), `resident.manage` (residents), `billing.invoice` (opening balances), `allocation.checkin` (occupancy) |
| accountant | ● "balances" | `opening_balances` only | `billing.invoice` |
| warden, maintenance, resident | — | none | — |

- The import never grants more than the forms do: each kind also checks the permission its
  form needs, on the batch's property.
- An accountant choosing another kind → `FORBIDDEN`. The "balances" qualifier is enforced here,
  as the comment in `permissions.ts` promises.
- Warden, maintenance and residents don't see the Imports section; its pages answer 403
  (`forbidden()`, ADR-022) and its actions `FORBIDDEN`.
- A support operator under a grant sees nothing of it (`import.manage` is a write permission
  and not in `SUPPORT_VIEW_PERMISSIONS`).
- `import.manage` is classified `write` already: a read-only organisation gets `ORG_READ_ONLY`
  on every import action; the batch list and reports stay readable.
- Every batch belongs to one property. A property outside the caller's scope, another
  organisation's batch or property, or an unknown id → `NOT_FOUND`.

### F5.1 Templates, upload and mapping
- **Templates** `GET /api/import-templates/:kind?format=csv|xlsx&org=<slug>`:
  - `import.manage` (and the kind rule above), else 404;
  - a header row with the field names, one example row marked as an example, and for XLSX a
    second sheet "Notes" describing each column (required, format, example);
  - the example row is recognised and skipped when the file comes back unchanged.
- **Fields per kind** (required ✱; money in rupees with up to 2 decimals, stored in paise;
  dates `YYYY-MM-DD` or `DD/MM/YYYY`):
  - `inventory`: room type ✱, capacity ✱ (1…`MAX_BEDS_PER_ROOM`), monthly rate ✱ (for a new
    room type; an existing type's rate card is left as it is), room number ✱, bed code ✱,
    block, floor, accessible (yes/no). One row per bed; rows of the same room number make one
    room.
  - `residents`: full name ✱, phone ✱, email, emergency contact name, phone and relation, ID
    type (none, passport, driving licence, voter ID, PAN, other), ID number (only its last 4
    characters are kept, at parse, before anything is staged), notes. The batch's property is
    the preferred property.
  - `opening_balances`: resident phone ✱ (or email when there is no phone), amount due ✱
    (> 0 in part 1), due date (default the cutover date), note (per row, ≤ 200 characters).
  - `occupancy` (part 2): resident phone ✱, bed code ✱, moved in on ✱, monthly rate ✱, billing
    cycle ✱, deposit agreed ✱, deposit already paid.
- **Upload** (`requestImportUpload`, `import.manage`: kind, propertyId, fileName, contentType,
  sizeBytes):
  - `.csv` (`text/csv`) or `.xlsx` only, else `FILE_TYPE_NOT_ALLOWED`; more than
    `IMPORT_MAX_BYTES` → `FILE_TOO_LARGE`;
  - creates the batch `pending_upload` with a storage key `org/<orgId>/<uuid>` (never the file
    name) and answers a presigned POST (ADR-011) limited to the size and type;
  - audit `import_batch.created`.
- **Confirm** (`confirmImportUpload`, `import.manage`: batchId):
  - checks the object: missing → `UPLOAD_MISSING`; an `.xlsx` whose first bytes are not a zip,
    or a `.csv` that isn't UTF-8 text (or holds NUL bytes) → `UPLOAD_MISMATCH`, and the object is
    deleted;
  - an `.xlsx` whose uncompressed size is above `IMPORT_MAX_UNCOMPRESSED_BYTES` →
    `UPLOAD_MISMATCH` (zip bomb), before any parsing;
  - computes the file's SHA-256. If a batch of the same organisation and kind with that hash
    exists and is not cancelled, this one is cancelled and the existing batch is returned with
    `existing: true` (ADR-008; doc 03's `FILE_ALREADY_IMPORTED` becomes this result, not an
    error);
  - otherwise the batch becomes `uploaded` and an `import.parse` job is enqueued and kicked.
- **Parse** (job `import.parse`):
  - reads the first sheet (XLSX: cell values as text, a formula cell's cached value, never
    evaluated) or the CSV (RFC 4180, a UTF-8 BOM allowed);
  - blank rows are dropped; more than `IMPORT_MAX_ROWS` data rows → batch `failed` with
    `TOO_MANY_ROWS`;
  - stores one import row per data row (row number as in the spreadsheet, values by header),
    `IMPORT_CHUNK_ROWS` per transaction;
  - proposes a mapping: a header equal to a template field, ignoring case, spaces and
    punctuation, is mapped to it;
  - the batch becomes `parsed` with its headers and row count.
- **Mapping** (`setImportMapping`, `import.manage`: batchId, mapping header → field, plus for
  `opening_balances` the cutover date, source and note):
  - every required field mapped once, no field mapped twice, else `VALIDATION_FAILED` naming
    the fields;
  - setting a mapping on a `validated` batch clears its dry-run results (back to `mapped`);
  - audit `import_batch.mapped`.

### F5.2, F5.3 Dry run, review and report
- **Dry run** (`runDryRun`, `import.manage`: batchId; job `import.validate`):
  - allowed from `mapped` or `validated`, else `INVALID_TRANSITION`;
  - validates every row in chunks with batched lookups (one query per chunk, not per row);
  - each row gets a list of errors `{field, code, message}` and an outcome: `valid`, `invalid`,
    `duplicate` (needs a resolution) or `exists` (the record is already there: skipped);
  - writes only the batch's own import rows and counts: no domain row, no ledger row, no domain
    audit row, no job other than its own (F5.3, "dry run writes nothing");
  - the batch becomes `validated` with counts (rows, valid, invalid, duplicate, exists) and, for
    opening balances, the count and total of the valid rows.
- **Row rules:**
  - every kind: required values present; formats (phone to E.164 like the form, email, dates,
    money with at most 2 decimals, up to 10^12 paise); text lengths as in the forms;
  - `inventory`: capacity within limits; a room's rows agree on room type, block, floor and
    accessible; a bed code already in the property → `exists`, a bed code twice in the file →
    `invalid` on the later row; a room number that exists in the property gets new beds added
    to it (rule of `addBeds`); new beds above the plan's bed quota → every new-bed row
    `invalid` with `PLAN_LIMIT_BEDS` and the batch can't be committed;
  - `residents`: an ID type of Aadhaar, or an ID number that looks like one (12 digits) →
    `invalid` (`AADHAAR_NOT_ALLOWED`; N6, never stored); a possible duplicate of an existing
    resident (the residents rule: phone, email, or name plus ID last 4, in this organisation
    only) or of an earlier row in the file → `duplicate`, with the candidates (name, masked
    phone, status; or the earlier row number);
  - `opening_balances`: the resident is found by phone (else email) in this organisation and in
    the caller's scope, else `RESIDENT_NOT_FOUND`; two residents match → `AMBIGUOUS_RESIDENT`;
    the resident already has a live opening balance → `exists`; the same resident twice in the
    file → `invalid` on the later row.
- **Review** (`setRowResolutions`, `import.manage`: batchId, `{rowNumber, resolution}[]` or
  `{all: resolution}` for the duplicate rows; resolution `skip` | `create`):
  - only `duplicate` rows take a resolution; the default is `skip`;
  - `create` on a resident duplicate is the form's "Create anyway": the commit audits it as
    `resident.duplicate_confirmed` with the candidate ids;
  - allowed while `validated`; audit `import_batch.reviewed` (one row per call, with counts).
- **Review screen:** counts, a table of rows filterable by outcome with their errors next to the
  field, duplicates with their candidates and a resolution control, and "Download report".
- **Cancel** (`cancelImport`, `import.manage`: batchId) **[added]**: allowed before
  `committing`; the batch becomes `cancelled`, its file is deleted, and the same file can be
  uploaded again. Audit `import_batch.cancelled`.
- **Report** `GET /api/import-batches/:batchId/report?org=<slug>`:
  - `import.manage` on the batch's property, else the same 404 for every refusal;
  - a CSV (UTF-8 with BOM, RFC 4180): row number, outcome, resolution, committed record id, the
    error codes and messages, then the mapped values; formula-leading cells prefixed with `'`
    (ADR-016);
  - available from `validated` on; after the commit it is the import report (F5.2).

### Commit (F5.3)
- **Commit** (`commitImport`, `import.manage`: batchId, and for opening balances
  `confirm: {count, totalPaise}`):
  - allowed from `validated` (else `BATCH_NOT_VALIDATED`), or `failed` after a commit started
    (it resumes);
  - a batch with a batch-level error (the plan quota) → `PLAN_LIMIT_BEDS`;
  - opening balances: the confirmed count and total must equal the dry run's valid rows, else
    `TOTALS_MISMATCH` (F5.4 "balance confirmation"; PRD "imported totals match approved
    source");
  - the batch becomes `committing`, a job `import.commit` (dedup `import:commit:<batchId>`) is
    enqueued and kicked. A commit of a batch already `committing` or `committed` returns it as it
    is. Audit `import_batch.commit_started`.
- **The job:**
  - commits rows in row order after a cursor, `IMPORT_CHUNK_ROWS` per transaction;
  - only rows `valid`, or `duplicate` resolved `create`, and without a created record yet;
  - each row in its own savepoint: it re-checks the row's rules under lock and creates the
    record through the same domain function the form uses (no second copy of the rules), then
    stores the record id on the row. A row that fails now (a bed code taken since the dry run,
    a resident created since) is marked `invalid` with its code and the chunk goes on ("invalid
    rows isolated");
  - a chunk that throws rolls back whole and the job retries it; rows already committed are
    skipped by their record id (resume without duplicates);
  - the batch ends `committed` with counts (created, skipped, failed at commit) and, for opening
    balances, the committed total. It ends `failed` after `JOB_MAX_ATTEMPTS`, or at once with
    `ORG_READ_ONLY` when the organisation turns read-only; committing again resumes it.
  - the file is deleted from storage once the batch is `committed` (the hash stays, so the same
    file is still recognised) **[added]**.
- **What each kind creates** (each with its usual audit action, `after.importBatchId` set, and
  the importing user as actor):
  - `inventory`: room types (`room_type.created`, with the row's monthly rate as its first rate
    card from the cutover date or today), rooms with their beds (`room.created`), beds added to
    an existing room (`beds.added`); the bed quota is checked per chunk with `assertQuota`;
  - `residents`: a `prospect` resident (`resident.created` or `resident.duplicate_confirmed`);
  - `opening_balances`: an invoice of kind `opening_balance` (A161) for the resident in the
    batch's property:
    - one line of kind `opening_balance` for the amount; issue date today, due date the row's
      or the cutover date;
    - its own `INV-` number (gap-free with the other kinds), a snapshot that carries the
      provenance (source, batch note, row note, cutover date, batch id) and a PDF titled
      "Opening balance";
    - one ledger transaction of type `opening_balance`: `receivable` +amount,
      `revenue_rent` −amount, memo = the provenance (doc 04 §4.2.6);
    - no late-fee job; audit `invoice.issued` with `kind: opening_balance`;
    - at most one non-void opening balance invoice per resident (database index); a correction
      is a void (billing's rules and approvals) and a new import.
  - Audit `import_batch.committed` at the end, with the counts.

### Part 2: occupancy, deposits held and advances (after feature 6)
- **`occupancy`** (needs `allocation.checkin` on the property): for a resident found as in
  opening balances and a vacant, allocatable bed of the property, the commit assigns the bed and
  checks the resident in through the allocation services:
  - the stay's agreed rate, cycle and deposit are the row's;
  - check-in date = moved in on; billing start = the batch's cutover date (or the move-in date
    if later), so the first cycle run bills from the cutover and never the months before it;
  - a bed that is not allocatable, a resident with an active stay, or a move-in date after the
    cutover → `invalid`.
- **Deposits already held:** when "deposit already paid" > 0, the commit issues the stay's
  deposit invoice itself (so the cycle run doesn't) and records an opening payment of that
  amount allocated to it, through feature 6's payment function with method `opening_balance`
  and the batch provenance, sending no receipt mail. Paid more than agreed → `invalid`.
- **Advances:** an opening balance row with a negative amount records an unallocated opening
  payment (a credit) through the same function.
- Audit: the allocation and payment actions as the forms write them, with `importBatchId`.

### Screens (design system: `PageHeader`, `StatTile`, `EmptyState`, `tableClasses`, `ui/*`)
- **Imports** (`/o/[orgSlug]/imports`, nav section "Imports", `import.manage`): batches newest
  first (kind, property, file name, status, counts, who, when), 20 per page; "New import";
  empty state with the template links.
- **New import** (`/imports/new`): kind (an accountant sees opening balances only), property,
  file; template links for the kind; the upload shows progress and errors inline.
- **Batch** (`/imports/[batchId]`): a stepper (Upload → Map → Dry run → Review → Commit →
  Report):
  - mapping: each header with a field picker, required fields marked; for opening balances the
    cutover date, source (≤ 120 characters) and note (≤ 500 characters), all required;
  - progress refreshes while a job runs (a client poll that calls a kick action), announced
    politely (`aria-live`);
  - the confirm dialog for opening balances asks for the count and total from the old system
    and shows the dry run's;
  - every form shows its errors next to the field, keeps its input, and disables its button
    while pending; 320 px and keyboard paths work.

### Audit (one row per write, in its transaction)
New `AUDIT_ACTIONS`: `import_batch.created`, `import_batch.mapped`, `import_batch.reviewed`,
`import_batch.cancelled`, `import_batch.commit_started`, `import_batch.committed`,
`import_batch.failed`. Confirm, parse and dry run write no audit row (they change only the
batch's own staging). Records created by a commit carry their usual action, one row each.

### Errors (deltas against doc 03 §3.3/§3.6)
- **New:** `TOTALS_MISMATCH` (409), `BATCH_NOT_VALIDATED` (409; doc 03 names it).
- **Reused:** `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `UPLOAD_MISSING`, `UPLOAD_MISMATCH`,
  `TOO_MANY_ROWS`, `PLAN_LIMIT_BEDS`, `INVALID_TRANSITION`, `VALIDATION_FAILED`, `NOT_FOUND`,
  `FORBIDDEN`, `ORG_READ_ONLY`.
- **Dropped:** `FILE_ALREADY_IMPORTED` (the existing batch is returned, `existing: true`).
- **Row codes** (in import rows and the report, not action errors): `REQUIRED`,
  `INVALID_FORMAT`, `TOO_LONG`, `OUT_OF_RANGE`, `CONFLICTING_ROOM`, `DUPLICATE_IN_FILE`,
  `POSSIBLE_DUPLICATE`, `AADHAAR_NOT_ALLOWED`, `RESIDENT_NOT_FOUND`, `AMBIGUOUS_RESIDENT`,
  `PLAN_LIMIT_BEDS`, `BED_CODE_TAKEN`, `ROOM_NUMBER_TAKEN`, `BED_NOT_ALLOCATABLE`,
  `RESIDENT_HAS_STAY`, `DEPOSIT_ABOVE_AGREED` and `EXISTS`.
- **New actions:** `requestImportUpload`, `confirmImportUpload`, `setRowResolutions`,
  `cancelImport`, `continueImport` (the page's kick). `createImportBatch` of doc 03 becomes
  `requestImportUpload` + `confirmImportUpload`.

## Acceptance criteria
- AC1: (F5.1 templates) For each kind and both formats, the template route as owner answers the
  file with the kind's headers in order, the example row and (XLSX) the Notes sheet; parsing the
  unchanged template gives zero data rows. An accountant gets the `opening_balances` template
  and 404 for `residents`; a warden, maintenance, resident, signed-out caller or another
  organisation's slug gets the same 404.
- AC2: (F5.1 upload, ADR-011)
  - `requestImportUpload` answers a presigned POST limited to `IMPORT_MAX_BYTES` and the type;
    a `.pdf`, an unknown type or a size above the limit → `FILE_TYPE_NOT_ALLOWED` /
    `FILE_TOO_LARGE` and no batch;
  - confirm without an object → `UPLOAD_MISSING`; an `.xlsx` that is not a zip, a `.csv` with
    NUL bytes or invalid UTF-8, or an `.xlsx` whose entries uncompress beyond
    `IMPORT_MAX_UNCOMPRESSED_BYTES` → `UPLOAD_MISMATCH` with the object deleted and nothing
    parsed;
  - the storage key is `org/<orgId>/<uuid>` and never contains the file name.
- AC3: (F5.1 parse and mapping)
  - A CSV with a BOM, quoted commas and line breaks, and the same data as XLSX (with a formula
    cell and a date cell) give identical import rows; formulas are not evaluated (the cached
    value is stored as text); blank rows are dropped; row numbers match the spreadsheet;
  - `IMPORT_MAX_ROWS` + 1 rows → batch `failed` with `TOO_MANY_ROWS` and no rows kept;
  - the proposed mapping maps template headers written in another case or with spaces;
  - a mapping that misses a required field or maps one twice → `VALIDATION_FAILED` naming it;
    re-mapping a validated batch clears its results.
- AC4: (F5.3 "dry run writes nothing", tracer) A residents CSV of 5 rows (3 valid, 1 with a bad
  phone, 1 with an Aadhaar ID type) dry-runs to counts 3 valid / 2 invalid with the row errors
  `INVALID_FORMAT` (phone) and `AADHAAR_NOT_ALLOWED`. Row counts of every domain table, the
  ledger, `audit_log` and `jobs` other than the batch's own are unchanged by the dry run.
  Committing creates exactly 3 `prospect` residents in the batch's property, each audited
  `resident.created` with `importBatchId`, and the batch ends `committed` with created 3, failed
  2. No ID number is stored beyond its last 4, in the residents or the import rows.
- AC5: (F5.3 "repeat batch idempotent", ADR-008)
  - uploading the same bytes again for the same kind returns the first batch with
    `existing: true`, and the new one is cancelled;
  - the same bytes as another kind, or after the first batch was cancelled, make a new batch;
  - `commitImport` twice, or while committing, enqueues one job and creates each record once;
  - a commit chunk that throws after some rows rolls back whole; the retried job finishes with
    each row's record created once; a second `runJobs` after `committed` creates nothing.
- AC6: (F5.2 "invalid rows isolated")
  - With `IMPORT_CHUNK_ROWS` = 2 and 5 valid rows, the commit runs 3 chunks and the batch's
    progress is visible after each;
  - a bed code taken (by another request) between the dry run and the commit marks only that row
    `invalid` with `BED_CODE_TAKEN` at commit; the other rows of its chunk commit;
  - the report CSV lists every row with outcome, resolution, record id and errors; a cell
    starting with `=`, `+`, `-` or `@` is prefixed with `'`.
- AC7: (F5.2 duplicates, F4.4)
  - A residents file with a row matching an existing resident's phone, a row matching one by
    name and ID last 4, and two rows with the same phone gives three `duplicate` rows with their
    candidates (masked phone) or the earlier row number;
  - candidates come only from this organisation: the same phone in organisation B is not a
    duplicate and is never shown;
  - unresolved duplicates are skipped at commit; `create` creates the resident audited
    `resident.duplicate_confirmed` with the candidate ids; `{all: "skip"}` resolves every
    duplicate row; a resolution on a non-duplicate row → `VALIDATION_FAILED`.
- AC8: (F5.1 inventory) An inventory file for property P with 2 room types, 3 rooms and 7 beds
  (one room already existing with one bed, one bed code already in P) dry-runs to 6 valid and 1
  `exists`; committing creates the room types with their rate cards, the 2 new rooms with their
  beds and the beds added to the existing room, each with its usual audit row; rows of one room
  that disagree on its room type → `CONFLICTING_ROOM`; capacity 0 or above
  `MAX_BEDS_PER_ROOM` → `OUT_OF_RANGE`.
- AC9: (F17 quotas) With 3 beds left on the plan, an inventory batch adding 5 beds marks the 5
  new-bed rows `PLAN_LIMIT_BEDS` at the dry run and `commitImport` → `PLAN_LIMIT_BEDS`; if the
  quota shrinks between the dry run and the commit, the commit creates beds only up to the
  quota and marks the rest `PLAN_LIMIT_BEDS`. The organisation never holds more beds than its
  plan.
- AC10: (F5.4 opening balances, invariants 2 and 3)
  - An opening-balances batch of 4 rows (amounts 1,500.50, 2,000, 0 and an unknown phone) with
    cutover 2027-01-01, source "Old register" and note: dry run → 2 valid (total `350050`
    paise), 1 `OUT_OF_RANGE`, 1 `RESIDENT_NOT_FOUND`;
  - `commitImport` with `{count: 2, totalPaise: 350000}` → `TOTALS_MISMATCH` and nothing
    created; with `{2, 350050}` it issues 2 invoices of kind `opening_balance` with gap-free
    numbers, each with one line, the provenance in its snapshot, no late-fee job, and one ledger
    transaction of type `opening_balance` (`receivable` +amount, `revenue_rent` −amount, memo =
    provenance) that sums to zero; `amountDue` of each equals its amount; Σ ledger `receivable`
    = Σ non-void invoice totals (billing's invariant helper);
  - a mapping without source, note or cutover date → `VALIDATION_FAILED`;
  - a second batch for the same resident → `exists`; inserting a second live opening balance
    invoice for a resident as `app_rw` bypassing services fails (unique index); after voiding
    the first (billing's void), a new batch imports again;
  - the invoice PDF renders with the title "Opening balance" and the provenance.
- AC11: (permissions, doc 03 §3.5) For every import action, the template and report routes:
  owner and admin are allowed for every kind; an accountant only for `opening_balances`
  (`FORBIDDEN` for the others); warden, maintenance and resident → `FORBIDDEN` (pages 403); an
  admin scoped to property P → `NOT_FOUND` for a batch or upload of property Q; a support
  operator under an active grant → refused; nothing is written on any refusal.
- AC12: (invariant 5, N5) `import_batches` and `import_rows` have RLS enabled and forced; inside
  organisation B's `withTenant`, A's batches and rows are invisible and can't be inserted,
  updated or claimed; every import action and route given A's batch id as a member of B →
  `NOT_FOUND`; the jobs of A's batch never read B's rows.
- AC13: (F17.3 read-only) In a read-only organisation every import action →
  `ORG_READ_ONLY` and writes nothing, while the list, the batch page and the report still work;
  a commit job running when the organisation turns read-only stops `failed` with
  `ORG_READ_ONLY`, and committing again after renewal finishes it without duplicates.
- AC14: (invariant 6, audit) Each import action writes exactly one audit row of its action
  (`import_batch.*`) in its transaction; confirm, parse and dry run write none; each record
  created by a commit writes its usual single audit row with `importBatchId`; the audit sweep
  (`isolation-and-audit.test.ts`) knows every new action.
- AC15: (ADR-024, export registry) `import_batches` and `import_rows` are classified: the export
  writes batch metadata (kind, property, file name, hash, status, counts, provenance) and row
  outcomes and errors, omits storage keys and raw row values with a reason, and purge
  anonymises the raw values and deletes the batch files; the catalogue test passes.
- AC16: (N1 limits, env) `IMPORT_MAX_ROWS` (25,000), `IMPORT_MAX_BYTES` (5 MB),
  `IMPORT_MAX_UNCOMPRESSED_BYTES` (50 MB) and `IMPORT_CHUNK_ROWS` (1,000; 1–5,000) are read from
  `src/server/env.ts` with bounds, listed in `.env.example`, the README and doc 09 §9.5; a 20,000-
  row residents file dry-runs with one lookup query per chunk (counted in the test) and commits
  through the job runner within the runner's budget per call.
- AC17: (demo, A1) After `pnpm db:seed-demo`, the demo organisation has one committed residents
  batch with its report and one validated inventory batch with a duplicate-free review waiting
  to be committed, both made through the real pipeline from bundled sample files; seeding again
  adds nothing.
- AC18: (part 2, occupancy) After feature 6 is merged: an occupancy batch with cutover
  2027-01-01 checks a resident in on a vacant bed with move-in 2026-06-10 and billing start
  2027-01-01; the 2027-01-01 cycle run bills January only (no catch-up from June) and issues no
  deposit invoice when the commit issued it; an occupied, blocked or archived bed, a resident
  with an active stay, or a move-in after the cutover → `invalid` with its code; retrying the
  commit creates one stay per row (exclusion constraints).
- AC19: (part 2, deposits held and advances) With "deposit already paid" 10,000 of 10,000
  agreed, the stay's deposit invoice is issued by the commit and its amount due is 0 through an
  opening payment (method `opening_balance`, provenance, no receipt mail); paid above agreed →
  `DEPOSIT_ABOVE_AGREED`; an opening balance of −500 records an unallocated credit of 500 for
  the resident; the ledger stays balanced and `deposit_liability` holds 10,000.

## Edge cases and failure modes
- **Same file twice / double click:** the hash returns the existing batch; commit is
  idempotent by its job's dedup key and each row's record id.
- **Same rows in a different file** (an operator fixes 3 rows and uploads the whole sheet
  again): a new batch; rows already imported come back `exists` (bed codes, opening balances)
  or `duplicate` (residents) and are skipped by default.
- **Concurrency:** two dry runs of one batch: the batch row is locked and the second is a
  no-op returning the batch; a commit and a re-map: the commit locks the batch, re-map of a
  `committing` batch → `INVALID_TRANSITION`.
- **State changed after the dry run:** every row is re-checked under lock at commit; the row,
  not the batch, fails.
- **Crash mid-chunk:** the transaction rolls back; the lease expires; the job resumes from the
  cursor.
- **Malicious files:** XLSX zip bombs (uncompressed size cap before parsing), formulas (never
  evaluated, escaped in the report), huge cells (each value ≤ 1,000 characters, else
  `TOO_LONG`), external links and macros (ignored: only cell values are read), a CSV with 10,000
  columns (headers capped at 100, else `UPLOAD_MISMATCH`).
- **Dates:** `DD/MM/YYYY` and `YYYY-MM-DD`; Excel date cells are read as calendar dates (no time
  zone shift); an ambiguous `MM/DD` is never guessed.
- **Phones:** normalised like the form (Indian numbers by default); the same person written
  `+91 98…` and `098…` is one phone.
- **Money:** "1,500.50", "1500.5" and "₹1,500.50" are accepted; more than 2 decimals →
  `INVALID_FORMAT`; never floating point (parsed as text to paise).
- **Another organisation's or property's ids:** `NOT_FOUND`; duplicate candidates never cross
  organisations.
- **Archived property:** `requestImportUpload` and `commitImport` → `INVALID_TRANSITION`.
- **Scheduler missing:** the batch page's kicks drive parse, dry run and commit; the route
  finishes what's left.
- **Personal data in staging:** import rows hold the uploaded values (minus all but the last 4 of
  an ID number) until purge (TD162); the file itself is deleted at commit or cancel.

## Non-functional
- **Speed** (doc 02 §2.9, doc 10 §10.1): each action is one short transaction (p95 < 300 ms);
  1,000-row chunks with one lookup query per chunk per rule; 20,000 rows dry-run in under a
  minute across runner calls; parsing streams the XLSX (bounded memory).
- **Limits** (env): `IMPORT_MAX_ROWS`, `IMPORT_MAX_BYTES`, `IMPORT_MAX_UNCOMPRESSED_BYTES`,
  `IMPORT_CHUNK_ROWS`; jobs use `JOB_*`; lists `PAGE_SIZE`.
- **Integrity:** `UNIQUE(org_id, kind, file_sha256) WHERE status <> 'cancelled'`;
  `UNIQUE(batch_id, row_number)`; the unique live opening balance per resident; billing's and
  the ledger's triggers apply unchanged.
- **Accessibility:** 320 px, keyboard, labelled controls, errors next to their field, progress
  announced politely; the row table scrolls horizontally inside its card.
- **Logs:** job outcomes with batch id, kind, counts and error codes; never cell values, names
  or phones.
- **Dependencies:** `exceljs` (XLSX read and template write) and `papaparse` (CSV), both already
  accepted by ADR-016; pinned exact, server-only. `fflate` (already installed) reads the zip
  directory for the uncompressed-size check.

## Interpretations (open questions resolved here)
| Question | Decision | Based on |
|---|---|---|
| Which kinds? | `inventory`, `residents`, `opening_balances` (part 1) and `occupancy` (part 2). Doc 04's `beds` kind is `inventory` (room types, rooms and beds together, since a bed needs its room) | doc 04 §4.2.9; PRD "one current record" |
| Is the uploaded file a `documents` row? | No: `documents` belong to a resident. The batch holds its own storage key (like `org_exports`), deleted at commit or cancel | ADR-011 key scheme; doc 04 named `file_document_id` before residents built `documents` |
| Partial commit or all-or-nothing? | Valid rows commit; invalid rows are isolated and reported | PRD AC "invalid rows isolated" |
| How are opening balances represented? | An `opening_balance` invoice with one line and a ledger transaction of type `opening_balance` (A161) | doc 04 §4.2.6 posting; payments allocate to invoices, so dues stay payable without a second mechanism |
| "Balance confirmation" | The user re-enters the old system's count and total; the commit refuses a mismatch | F5.4; PRD AC "imported totals match approved source" |

**Register** (doc 01 §1.6, ticket 05 writes them): A160 kinds per property and properties
created in the app; A161 opening balance invoices; A162 control-total confirmation; A163 cancel
and file deletion at commit; A164 cutover date and billing start for occupancy (part 2).

## Decisions taken (coordinator to confirm)
| # | Decision | Default taken | Reason |
|---|---|---|---|
| D1 | Split | Part 1 = tickets 01–05 (no unbuilt dependency); part 2 = ticket 06 after feature 6 | Occupancy with a paid deposit needs an opening payment; without it a migrated resident would show the deposit as due |
| D2 | Opening balances' dependency on feature 6 | None for dues: the ledger core and invoices are billing's and exist. Feature 6 must allocate payments to `opening_balance` invoices like any invoice, and expose a payment function usable with method `opening_balance` (part 2) | `src/server/ledger/post.ts` and `amountDue` exist; feature 6 changes only `amountDue` and statuses |
| D3 | Posting account | `revenue_rent` per doc 04 §4.2.6; feature 10's revenue reports exclude ledger type `opening_balance` from period revenue | Keeps doc 04; an equity account would be a new ledger account owned by feature 6 |
| D4 | One property per batch | Yes | One scope check, one quota, simple mapping; operators migrate property by property |
| D5 | Properties from a file | Not imported (TD160) | Policies don't fit a sheet; few per organisation |
| D6 | Duplicate resolution | `skip` (default) or `create`; no "merge into existing" | Merge would be an update import (TD161); residents' rule reused as is |
| D7 | Second approver for opening balances | None; the control total is the check, and every invoice is audited | A single-owner PG has nobody to approve; ADR-006's maker-checker covers refunds and adjustments, which this isn't |
| D8 | Raw values retention | Kept in import rows until purge (TD162); the file deleted at commit | The report needs the values; minimised by cutting ID numbers at parse |
| D9 | Libraries | `exceljs` + `papaparse` (ADR-016, accepted): no new ADR | Already decided; zip-bomb check with `fflate` |
| D10 | Job model | Three job types on billing's runner (`import.parse`, `import.validate`, `import.commit`), each one chunk per call | ADR-023 reuse; 60 s limit |

## Decisions
- No new ADR is needed: ADR-008 (batch hash), ADR-010/023 (jobs), ADR-011 (storage) and
  ADR-016 (libraries) cover it.
- **Doc 04 changes (ticket 05):** `import_batches` gains property, storage key (instead of
  `file_document_id`), cursor, provenance and `cancelled`/`pending_upload`/`parsing`/`parsed`/
  `mapped` statuses; `import_rows` gains `outcome`, `resolution`, `errors`; invoice kind and
  line kind `opening_balance` with the unique live index.
- **Debt registered (ticket 05):** TD160 properties not importable; TD161 no update imports;
  TD162 staged raw values kept until purge.
- **Seams used:** `findDuplicates` (residents), `createRoom`/`addBeds`/`upsertRoomType`/
  `setRateCard` internals (inventory, called with the caller's transaction), `assertQuota`,
  billing's invoice numbering, snapshot and `postTransaction`, `enqueue`/`registerJob`,
  `FileStorage` (a new bounded `getObject`).
