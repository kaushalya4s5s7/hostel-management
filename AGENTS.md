# AGENTS.md: Hostel Management

Multi-tenant SaaS for hostels and PGs: properties, beds, residents, billing, payments, ledger,
checkout, maintenance and a resident portal (PRD Phase 1, FR-01…FR-17).
Next.js 16.5 (App Router) + React 19.3 + TypeScript strict, PostgreSQL 16, AWS Amplify (`ap-south-1`).

**State (2026-12-08):** Phase 1 is complete and live. New work starts at
[`docs/tech-debt.md`](docs/tech-debt.md) "Pick up here".

This file is the **map**. Keep it short and point to deeper docs. A closer `AGENTS.md` wins for
its folder.

## Commands
| Task | Command |
|---|---|
| Set up (deps, git hook) | `scripts/init.sh` |
| Start the database (Postgres 16, Docker) | `pnpm db:up` |
| New migration after a schema change | `pnpm db:generate --name <change>` |
| **Definition of done** (format, lint, types, architecture, docs, plan, tests) | `scripts/verify.sh` |
| Fast gate (no tests) | `scripts/verify.sh --quick` |
| One test file | `pnpm vitest run tests/harness/repo-hygiene.test.ts` |
| End-to-end (builds the app; database up) | `pnpm test:e2e` |
| End-to-end against a deployed site (demo org only) | `E2E_BASE_URL=<url> pnpm test:e2e:live` |
| Parallel worktree (own test DB and port, retro R24) | `export TEST_DATABASE_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5433/hostel_wt_a_test E2E_PORT=3110` (database created once with `createdb`) |
| Run the app | `pnpm dev` → `http://localhost:3000` |
| Demo organisation (seed or restore; `DEMO_MODE=true` shows "Try the demo as …") | `pnpm db:seed-demo` |
| Give an existing verified account a platform role | `pnpm platform:grant <email> platform_admin\|support_operator` |
| What's planned / next ticket | `python3 scripts/plan.py status` / `python3 scripts/plan.py next docs/plans/<feature>` |

## Where things are
| You need | Read |
|---|---|
| Where code lives, layers, "where do I change X" | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| Domain words and synonyms to avoid | [`GLOSSARY.md`](GLOSSARY.md) |
| The product (never edited) | [`docs/product/PRD.md`](docs/product/PRD.md) |
| Requirements F/N/A and interpretations | [`docs/design/01-requirements.md`](docs/design/01-requirements.md) |
| Server actions, routes, permission matrix, error codes | [`docs/design/03-api-contract.md`](docs/design/03-api-contract.md) |
| Data model and invariants | [`docs/design/04-high-level-design.md`](docs/design/04-high-level-design.md) |
| Scale numbers, failure modes, latency budgets, deployment | [`docs/design/02-estimation.md`](docs/design/02-estimation.md), [`06`](docs/design/06-failure-modes-and-scaling.md), [`docs/architecture/10-production-architecture.md`](docs/architecture/10-production-architecture.md) |
| Why a decision was made (ADR-001…032) | [`docs/decisions/08-decisions.md`](docs/decisions/08-decisions.md) |
| Feature order, layout, config table | [`docs/roadmap/09-implementation-plan.md`](docs/roadmap/09-implementation-plan.md) |
| Specs (numbered ACs) / tickets + progress | [`docs/specs/`](docs/specs/) / [`docs/plans/`](docs/plans/) |
| What to do next, known debt | [`docs/tech-debt.md`](docs/tech-debt.md) |
| Past mistakes and their permanent fixes | [`docs/harness/retro-log.md`](docs/harness/retro-log.md) |
| Process (phases, gates, status) | [`docs/PIPELINE.md`](docs/PIPELINE.md) |

## Invariants (doc 04 §4.2.10; each gets its test in the feature that introduces it)
1. A bed has at most one active stay at a time; a resident has at most one active stay (exclusion constraints).
2. Money is integer paise. Ledger rows are never updated or deleted; every transaction sums to zero.
3. One cycle invoice per resident per period; an issued invoice never changes (corrections are adjustments).
4. Refund ≤ refundable balance, at most one per settlement; second approver at or above the threshold.
5. Tenant isolation in two layers: scoped queries + `authorize()`, and Postgres RLS. A foreign id → **404**.
6. Every mutation writes one audit row in the same transaction; side effects go through the outbox.
7. Retryable writes carry an idempotency key; a retry returns the first result.

## Conventions
- Pages, components and route handlers are thin. Business rules live in `src/server/<module>`;
  `.dependency-cruiser.cjs` enforces the layers.
- Tenant data is read and written only inside `withTenant(ctx, (tx) => …)`, and only through
  `tx`: a query on `db()` inside the callback runs outside the tenant (and with `DB_POOL_MAX`
  connections it can deadlock waiting for the one the transaction holds). The one exception is
  the user's own memberships across organisations: read-only, through `withUser(userId, …)`.
- Every entry point: `getCtx()` / `getPageCtx()` first, then `authorize(ctx, permission, resource)`.
- Use the glossary's words in code, tests, commits and docs.
- Every limit and toggle comes from env via one validated module (README config table).
- Behaviour beyond the PRD is tagged **[added]** and registered in doc 01 §1.6.
- Read `node_modules/next/dist/docs/` before writing Next.js code (block below).

## Workflow for a change
1. Find the spec and ticket (`docs/specs/`, `docs/plans/`), or write them from `docs/harness/`
   templates. Set the ticket's `status: claimed` first.
2. Write the failing test first (tag it `// ACn`), then the code.
3. `scripts/verify.sh` must print `verify: GREEN`. Commit on its exit code, never through `| tail`.
4. Set `status: resolved`, append to the feature's progress.md; problems go to the retro log.
5. Changed a path, command or module? Update this file or `ARCHITECTURE.md` in the same commit.

## Never
- Never skip, delete or loosen a test to get green. Fix the code, or ask the human.
- Never read or print `.env*` contents; never commit secrets (only `.env.example`, without values).
- Never add infrastructure or a dependency that changes the architecture without an ADR.
- Never use the Edge runtime (Amplify doesn't support it); never bypass RLS at runtime.
- Never edit `docs/product/PRD.md` or an applied migration; never run `drizzle-kit push` (its
  snapshot doesn't know the RLS policies, which live in custom migrations).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
