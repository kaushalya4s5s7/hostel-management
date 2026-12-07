# Parallel build: wave 3 (human-approved 2026-12-07)

Three tracks run at once, each by one builder (a Sonnet subagent) in its own git worktree, with
its own test database. The coordinator (the main session) writes the specs, merges, deploys and
runs the smoke test. This file is the contract between them; a builder that needs to break a
rule stops and reports instead.

## Tracks

| Track | Feature (spec) | Branch | Worktree | Test DB | Depends on |
|---|---|---|---|---|---|
| A | `residents` (F4) | `wt/residents` | `scratchpad/wt-res` | `hostel_wt_d_test` | properties-and-inventory (merged) |
| B | `subscriptions-and-support` (F17, part 1) | `wt/subs` | `scratchpad/wt-subs` | `hostel_wt_e_test` | properties-and-inventory (merged) |
| L | `landing-redesign` (design, [added]) | `wt/landing` | `scratchpad/wt-landing` | none (no DB) | — |

All three branch from `integration` at the same commit. The org export and account closure
(F17.2) wait for file storage (track A) and the job runner (feature 5); they are
`subscriptions-and-support` part 2, specified later.

## Who owns which files

Each track writes only inside its own module and pages. Shared files may be changed only as
listed here, by **appending** inside a block marked with the track's name, so a merge is a
union of blocks.

| Shared file | A (residents) | B (subscriptions) | L (landing) |
|---|---|---|---|
| `src/server/db/schema.ts` | append residents/documents tables at the end | append plans/subscriptions/support tables at the end | — |
| `drizzle/` migrations | see "Migrations" | see "Migrations" | — |
| `src/server/errors.ts` (codes) | append | append | — |
| `src/server/audit/actions.ts` | append | append | — |
| `src/server/identity/permissions.ts` + doc 03 §3.5 | no change (rows exist) | `platform.*` / `support.case` only | — |
| `src/server/identity/authorize.ts`, `ctx.ts`, `get-ctx.ts` | **no change** | owner: read-only check, support access | — |
| `src/server/inventory/*` | read only | quota checks in `createProperty`, `createRoom`, `addBeds` only | — |
| `src/server/env.ts`, `.env.example`, README config table, doc 09 §9.5 | append (storage vars) | append (plan/grace vars) | — |
| `src/components/shell/nav-items.ts` | append the Residents section | — (the platform console is outside `/o`) | — |
| `tests/db/isolation-and-audit.test.ts` | append its actions/audit cases | append its actions/audit cases | — |
| `src/app/page.tsx`, `src/components/landing/**`, landing assets | — | — | owner |
| `src/app/globals.css`, root `layout.tsx`, `src/components/ui/**` | — | — | **no change** (landing styles live in its own files) |
| `ARCHITECTURE.md`, README feature list, doc 03 rows | own rows, in the track's last ticket | own rows, in the track's last ticket | own row |

## Migrations

Drizzle numbers migrations in order, so two tracks can't both create `0017`. Rules:
- A builder generates migrations normally (`pnpm db:generate --name <change>`) on its branch.
  They are applied only to its own test database until merged.
- At merge, the coordinator merges **A first, then B**. If B's migrations collide, the
  coordinator regenerates them on top of A's (delete B's unapplied files and journal entries,
  `pnpm db:generate`, re-create B's custom RLS SQL with the next numbers). This is allowed
  because no environment has applied them.
- Each track keeps its RLS and custom SQL in clearly named custom migrations
  (`pnpm db:generate --custom --name <track>_<change>`) so they are easy to renumber.

## Ids in the docs

- **Retro:** builders do not number entries. Each track writes its entries to
  `docs/harness/retro-inbox/<track>.md` (created when a track first needs it; same format, heading `### R?: <title>`); the
  coordinator numbers them into `retro-log.md` at merge.
- **Debt:** A uses TD30–TD39 / KD30–KD39, B uses TD40–TD49 / KD40–KD49, L uses TD50–TD54
  (the doc-ids test checks uniqueness, not gaps).
- **ADRs:** a track that needs one writes it as `ADR-A1` / `ADR-B1` in its progress.md; the
  coordinator numbers and moves it.

## Process (the human's rules for this project)

- **Ticket size:** one ticket per PRD capability (doc 01 Fx.y), each a vertical slice: schema →
  service (rules + transaction + audit) → action → page.
- **Models:** builders run on Sonnet.
- **Before each commit:** `scripts/verify.sh --quick`. On a `wt/*` branch the pre-commit hook
  runs the quick gate plus the staged test files (R57); on every other branch it runs the full
  verify. Never bypass it.
- **Tests:** fast Vitest tests (real Postgres) only for safety-critical rules: tenant isolation
  and property scope, files, money, quotas, read-only, permissions, audit. No Playwright, no
  e2e: neither write nor run them.
- **Docs:** per ticket set its status and add one progress line; ARCHITECTURE, README and doc 03
  once, in the track's last ticket.
- **Shared database load:** every shell a builder uses exports `VITEST_MAX_WORKERS=2` (the
  pre-commit hook's full run inherits it), and runs only the test files it touched. Three
  uncapped full runs froze the Docker VM on 2026-12-07.
- **Never:** read or print `.env*`, push, edit an applied migration, loosen a test.

## Merge and release (coordinator)

1. When a track finishes, merge it into `integration` in this order: L any time; A before B.
   Then run the quick gate plus vitest on the merged tree.
2. When all three are merged, run one full `scripts/verify.sh`.
3. Deploy only with the human's go-ahead: merge `integration` → `main`. Amplify migrates, seeds
   and deploys. Infra needed first: the S3 bucket for documents plus its policy on the
   `hostel-amplify-compute` role (track A).
4. Smoke test on the live URL: `scripts/smoke.sh` plus each feature's checks.

## Standing rules from wave 4 (human-approved 2026-12-07)

- **Specs:** the coordinator approves each spec itself (`status: approved`, `approved_on`) and
  starts building at once; the human reviews in parallel and can stop a track. Deploys still
  need the human's go-ahead every time.
- **Gate:** builder commits on `wt/*` use the quick gate plus staged tests (hook, R57). The full
  suite runs at each merge into `integration` (that commit's hook) and before each deploy.
- **Up to three tracks per wave**, when the roadmap's dependencies allow.
- **Reserved slots, set by the coordinator before building:** each track gets a migration number
  range (it renames its generated files into the range before committing; the journal `idx`
  and `tag` must match), a debt id range and an ADR placeholder. Shared files (schema.ts,
  permissions, env.ts, `.env.example`, errors.ts, nav, isolation-and-audit test) are appended
  to only at the end of the file or the list, in a block with a `// <track>` comment, so
  merges are "keep both".
- **`.env.example`:** builders never touch it (a deny rule). A track lists its new keys in its
  final report; the coordinator adds them at merge.

## Wave 4 tracks (started 2026-12-07; specs approved by the coordinator under the standing rules)

| Track | Feature | Worktree / branch | Test database | Migrations | Debt ids | ADR placeholder |
|---|---|---|---|---|---|---|
| C | allocation-and-check-in (feature 4) | `wt-alloc` / `wt/alloc` | `hostel_wt_c_test` | 0024–0029 | TD60–69, KD60–69 | ADR-C1 |
| M | maintenance (feature 8) | `wt-maint` / `wt/maint` | `hostel_wt_f_test` | 0030–0035 | TD70–79, KD70–79 | ADR-M1 |

Decisions on the planners' open questions:
- **C:** the per-property `hold_hours` replaces a `HOLD_HOURS` env key; `RESIDENT_HAS_HOLD` is
  accepted [added]; a resident becomes `active` at check-in; rate changes without a move and
  future-dated transfers are out of scope.
- **M:** emergency mail goes out after commit until the outbox (feature 5), with KD70 for the
  gap; `ticket.view` and `task.view` are new read permissions; tasks stay in scope; the defaults
  are 3 photos, 7 reopen days, fixed categories, no accountant access; a read-only organisation's
  resident cannot raise a complaint.

Merge order: C first, then M. M's new env keys go into `.env.example` from the coordinator.

## Wave 5 tracks (started 2026-12-07; specs approved by the coordinator under the standing rules)

| Track | Feature | Worktree / branch | Test database | Migrations | Debt ids | Doc 01 ids | ADR placeholder |
|---|---|---|---|---|---|---|---|
| B | billing (feature 5) | `wt-bill` / `wt/bill` | `hostel_wt_g_test` | 0031–0038 | TD80–89, KD80–89 | A80–A89 | ADR-B5 |
| N | communications part 1 (feature 11) | `wt-comms` / `wt/comms` | `hostel_wt_h_test` | 0039–0044 | TD90–99, KD90–99 | A90–A99 | — |
| X | subscriptions part 2 (feature 13: export, closure, purge) | `wt-subs2` / `wt/subs2` | `hostel_wt_b_test` | 0045–0050 | TD100–109, KD100–109 | A100–A109 | ADR-S1 |

Builders insert their shared-file blocks at the end of each file or list, as before. At merge the
coordinator rebuilds `schema.ts` from git's stages (`git show :2:` / `:3:`), never by
concatenating conflict hunks (R64).

Decisions on the planners' open questions (all as the planners recommended):
- **B:** billing builds the ledger core; cycle invoice key includes `property_id`; `jobs` is a
  tenant table with forced RLS (ADR-B5); runs start by hand (TD80); January cycle start;
  maker-checker on voids too; `@react-pdf/renderer` in ticket 06 (ADR-016); billing-01 closes
  KD70 (emergency mail onto the outbox); no invoice email (communications part 2, KD81). Deploy
  needs `JOB_RUNNER_SECRET` in Secrets Manager and the Scheduler → `/api/jobs/run`, both with
  the human's go-ahead.
- **N:** announcement email on by default with opt-out; urgent announcements reach opted-out
  users (any publisher, audited); read state and delivery bookkeeping are not audited (delivery
  log is the record); page-driven email batches now (KD90); ticket notifications in part 1; no
  edit or withdraw (TD91); prospects with a portal account receive resident announcements; 20
  announcements per organisation per 24 h. `MAIL_MAX_PER_SECOND` is defined once at merge.
- **X:** `fflate` for the zip (ADR-016 amendment); export lists files, doesn't include them
  (TD101); inline export with budget (TD100); owner only; 30-day closure window; purge
  anonymises and keeps append-only and financial records (ADR-S1, KD100); purge started by a
  platform admin (TD102); residents keep portal read access until purge. Deploy needs
  `s3:DeleteObject` and `s3:AbortMultipartUpload` on the compute role, with the human's go-ahead.

Merge order: B first (later features depend on billing-01), then N, then X. Each merge commit
registers the earlier tracks' new tables in X's export registry once X is in.

## Waves 6–8 (planned 2026-12-07; specs drafted, the coordinator approves each wave at its start)

Ids are reserved now for all seven remaining specs, so the planners' provisional numbers no
longer clash (they were renumbered in the specs). Migration numbers are the wave order; a track
renames its generated files into its range right after `drizzle-kit generate` (R72).

| Wave | Track | Feature (spec) | Migrations | Debt ids | Doc 01 ids | ADR |
|---|---|---|---|---|---|---|
| 6 | P | payments-and-ledger (6) | 0049–0056 | TD110–119, KD110–119 | A110–A119 | ADR-025 |
| 6 | N | communications-part-2 (11) | 0057–0061 | TD150–159, KD150–159 | A150–A159 | ADR-026, ADR-027 |
| 6 | D | dashboard-and-reports part 1 (10) | 0062–0065 | TD130–139, KD130–139 | A130–A139 | — |
| 7 | C | checkout-and-settlement (7) | 0066–0070 | TD120–129, KD120–129 | A120–A129 | ADR-028 |
| 7 | R | resident-portal (9) | 0071–0073 | TD140–149, KD140–149 | A140–A149 | ADR-029 |
| 7 | I | bulk-import (12) | 0074–0077 | TD160–169, KD160–169 | A160–A169 | — |
| 8 | — | release (14) + dashboard part 2 | 0078– | TD170–179, KD170–179 | A170–A179 | ADR-030 |

Why this order: payments is the hub (checkout ticket 03+, portal ticket 05 and bulk-import
ticket 06 need it), communications part 2 and dashboard part 1 don't. Wave 7 starts when P is
merged. Release tickets 05–06 (live E2E, final reviews) need everything else deployed.

Cross-spec points to settle at wave start (each spec records its side):
- Payments allocates to `opening_balance` invoices and offers an `opening_balance` method
  (bulk-import ticket 06); revenue reports exclude the `opening_balance` ledger type.
- Paid invoices stop dues reminders through `amountDue`; payments adds an AC for it.
- Checkout approves a settlement only after the physical exit and posts deductions at
  approval, the refund separately (its D4, D8): a change from doc 04, confirmed by the human
  2026-12-07; checkout updates doc 04 when it is built.
- Portal access phases (ADR-029) need checkout to set `checked_out` and end the stay.
- AWS work in communications part 2 (SES configuration set, SNS topic) and release (Scheduler,
  Lambda, WAF, alarms, backups, budget) is shown to the human before anything is created.

## Wave 6 tracks (started 2026-12-07; specs approved by the coordinator under the standing rules)

| Track | Feature | Worktree / branch | Test database | E2E port |
|---|---|---|---|---|
| P | payments-and-ledger | `wt-pay` / `wt/pay` | `hostel_wt_c_test` | 3120 |
| N | communications-part-2 | `wt-comms2` / `wt/comms2` | `hostel_wt_d_test` | 3130 |
| D | dashboard-and-reports part 1 | `wt-dash` / `wt/dash` | `hostel_wt_e_test` | 3140 |

Ranges as in the waves 6–8 table. Decisions: every planner default in each spec's "Decisions
taken" table is accepted. Merge order: P first (N and D read `amountDue`, which P changes), then
N, then D.

## Wave 7 tracks, early part (started 2026-12-07 in a second session; specs approved by the coordinator)

Only the tickets that don't need payments-and-ledger. A second Claude session spawns the three
builders; this session (the coordinator) merges every `wt/*` branch into `integration`.

| Track | Feature | Tickets now | Worktree / branch | Test database | E2E port |
|---|---|---|---|---|---|
| C | checkout-and-settlement | 01, 02 | `../hostel-wt/wt-checkout` / `wt/checkout` | `hostel_wt_f_test` | 3150 |
| R | resident-portal | 01–04 | `../hostel-wt/wt-portal` / `wt/portal` | `hostel_wt_g_test` | 3160 |
| I | bulk-import | 01–05 | `../hostel-wt/wt-import` / `wt/import` | `hostel_wt_h_test` | 3170 |

Ranges as in the waves 6–8 table. The rest (checkout 03–06, portal 05–06, bulk-import 06) waits
for track P's merge.

## Env keys in parallel tracks (R65)

A builder never edits `.env.example` (deny rule) or the shared defaults in
`src/server/env.test.ts`. It puts its env assertions in its own test file
(`src/server/env-<track>.test.ts`) and lists each new key with its default in its final report.
At merge the coordinator adds the defaults to `env.test.ts` and asks the human for one
`printf '<KEY>=\n…' >> .env.example` covering every track of the wave.
