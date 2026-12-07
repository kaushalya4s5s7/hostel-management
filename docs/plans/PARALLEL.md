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
  `docs/harness/retro-inbox/<track>.md` (same format, heading `### R?: <title>`); the
  coordinator numbers them into `retro-log.md` at merge.
- **Debt:** A uses TD30–TD39 / KD30–KD39, B uses TD40–TD49 / KD40–KD49, L uses TD50–TD54
  (the doc-ids test checks uniqueness, not gaps).
- **ADRs:** a track that needs one writes it as `ADR-A1` / `ADR-B1` in its progress.md; the
  coordinator numbers and moves it.

## Process (the human's rules for this project)

- **Ticket size:** one ticket per PRD capability (doc 01 Fx.y), each a vertical slice: schema →
  service (rules + transaction + audit) → action → page.
- **Models:** builders run on Sonnet.
- **Before each commit:** `scripts/verify.sh --quick`. The pre-commit hook still runs the full
  verify; never bypass it.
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
