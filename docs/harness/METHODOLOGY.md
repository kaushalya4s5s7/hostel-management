# AI-Assisted Development Methodology (generalised)

> **For the agent reading this:** this is the build process: harness-engineered, spec-driven
> and gated. Apply it step by step and don't skip a gate. Every rule exists because an agent
> once broke it. It is independent of stack and domain; the stack-specific parts are listed
> in §3 under **ADAPT**.
>
> **Read order:** this file (how we build) → `SYSTEM-DESIGN.md` (how we design, and which
> patterns the code follows) → `docs/PIPELINE.md` (where the project is right now).

---

## 0. The core idea in five lines

1. **Agent = Model + Harness.** The model writes code. The harness keeps it honest: hooks,
   one verify gate, judge agents and templates. Skills drive the work; the harness enforces
   the rules whichever skill is running.
2. **Docs come before code.** Design → grilling → a spec with numbered ACs → tickets → TDD
   code. Each step is a file in a fixed folder.
3. **One definition of done:** `scripts/verify.sh` prints `verify: GREEN`. Hooks, the
   pre-commit hook, the build loop and CI all call the same script.
4. **Independent judges review the work.** A skeptical spec reviewer reads the diff against
   the ACs, and a black-box evaluator drives the running app. Neither ever edits code.
5. **Every mistake becomes a permanent fix** (`/retro`), in the cheapest layer that stops it
   for good: a sensor first, then a guide line, then a prompt change. A note alone is not a fix.

---

## 1. Repo layout (one kind of document per folder)

```
/
├── AGENTS.md            ← the MAP (≤ ~80 lines): stack, commands, where things are,
│                          invariants, conventions, workflow, never-list
├── CLAUDE.md            ← "@AGENTS.md" + Claude-only notes (hooks, skills, agents)
├── ARCHITECTURE.md      ← codemap, layers + allowed deps, invariant → code → test, where to change X
├── GLOSSARY.md          ← domain words + synonyms to AVOID
├── README.md            ← features, live link, config table (every env var), run/test
├── <src>/<area>/AGENTS.md  ← nested guides; the closest one wins
├── .claude/
│   ├── settings.json    ← hooks + permissions (deny reading .env)
│   ├── hooks/           ← guard_tests, post_edit_lint, stop_verify
│   ├── commands/        ← feature.md, slice.md, retro.md
│   └── agents/          ← spec-reviewer.md, evaluator.md
├── scripts/
│   ├── init.sh          ← deps, DB, migrations, activates git hooks
│   ├── verify.sh        ← THE gate (exit 0 green, 1 red, 3 env not initialised)
│   ├── plan.py          ← validates spec/ticket frontmatter + AC coverage; `next`, `status`
│   ├── check_docs.py    ← fails on dead paths in agent docs, version drift, oversized guides
│   ├── loop.sh          ← headless loop: one fresh agent per ticket
│   ├── smoke.sh         ← black-box checks against a running app or the live URL
│   └── git-hooks/pre-commit ← runs verify.sh on the STAGED snapshot
└── docs/
    ├── README.md        ← folder map
    ├── PIPELINE.md      ← phases, gates, current status table, progress log
    ├── product/         ← the brief / PRD as given (never edited)
    ├── design/          ← 01–06
    ├── research/        ← 07
    ├── decisions/08-decisions.md   ← all ADRs in one file
    ├── roadmap/09-implementation-plan.md
    ├── architecture/10-production-architecture.md
    ├── specs/<feature>.md          ← one per feature (frontmatter + numbered ACs)
    ├── plans/<feature>/NN-<slug>.md + progress.md ← tickets + handoff log
    ├── agents/          ← how skills use this repo (tracker, labels, domain docs)
    ├── harness/         ← METHODOLOGY, SYSTEM-DESIGN, templates, retro-log.md
    └── tech-debt.md     ← "pick up here" list + debt table with TRIGGERS
```

**Tracker: local markdown files only** (specs, tickets, progress). In a public repo this
history doubles as visible evidence of the process.

---

## 2. Phases and gates

```
Phase 0      Phase 1        Phase 2   Phase 3   Phase 4   Phase 5   Phase 6   Phase 7
Baseline ──► Refine design ─► Spec ──► Plan ───► Build ──► Verify ──► Learn ──► Ship
                               ▲                                        │
                               └──────── repeat 2–6 for each feature ───┘
```

A phase is done only when its **gate** passes. The status table at the top of
`docs/PIPELINE.md` is updated whenever a phase changes state.

### Phase 0: Baseline
- Commit the untouched starter or empty skeleton first.
- Install the harness (§3), run `scripts/init.sh` and then `scripts/verify.sh`.
- Install the skills (`mattpocock-skills`; fallbacks are in §7), with tracker = local files
  and docs = `docs/`.
- **Gate:** `verify.sh` is GREEN on the starter, and a deliberate lint error makes the
  post-edit hook fire. If the starter isn't green, fix that in its own commit.

### Phase 1: Refine the design (grill)
- Follow `SYSTEM-DESIGN.md`: docs 01–10, ADRs as Proposed.
- `/grill-with-docs` against `docs/design/`, `docs/decisions/`, `docs/roadmap/`. One question
  at a time; challenge every term.
- Outputs: ADRs Accepted or Rejected; `GLOSSARY.md`; register A1…An in doc 01 §1.6 (anything
  beyond the brief is tagged `[added]`); roadmap cut to the final feature list.
- **Gate:** no ADR still "Proposed"; every roadmap row maps to one feature; the human
  approves ("go and build").

### Phase 2: Spec (per feature)
- `/to-spec` → `docs/specs/<feature>.md` from `docs/harness/spec-template.md`.
- WHAT and WHY, never HOW. Numbered ACs (`- AC1: Given … when … then …`), each testable by a
  unit/integration test or by driving the app (HTTP or browser). Cite requirement ids
  (F/N/A) and ADRs.
- Edge cases: empty, huge, concurrent, partial failure, another tenant's data, wrong role,
  retry/duplicate.
- If the spec changes an architecture decision, append or amend an ADR.
- **Gate:** the human approves → `status: approved`, `approved_on: YYYY-MM-DD`. Frozen after.

### Phase 3: Plan (per feature)
- `/to-tickets` → `docs/plans/<feature>/NN-<slug>.md` from the ticket template, plus `progress.md`.
- Tracer-bullet vertical slices: each one fits one context, runs end to end (DB → service →
  UI/route) and is testable. Frontmatter: `id: <feature>-NN`, `status: ready-for-agent`,
  `spec:`, `depends_on: [ids]`, `acs: [AC1, …]`.
- **Gate:** `python3 scripts/plan.py validate` passes; every AC of an approved spec is covered
  (this runs inside verify.sh).

### Phase 4: Build (one ticket per context; follow `.claude/commands/slice.md` exactly)
1. Get your bearings without trusting memory: `pwd`, `AGENTS.md`, `progress.md`,
   `git log --oneline -15`.
2. `python3 scripts/plan.py next docs/plans/<feature>` picks the ticket.
3. Claim it: set `status: claimed` and save before anything else.
4. Read the spec's ACs and the nearest `AGENTS.md` for every folder you'll touch.
5. Run `verify.sh` first. If it exits 3, run `init.sh`. If it's red before you start, fix
   that and commit it separately.
6. TDD: write failing tests tagged with the AC they cover (`// AC3`), watch them fail,
   implement, watch them pass.
7. Run `verify.sh` until GREEN. Never skip, delete or loosen a test.
8. Set `status: resolved`. Leave every other ticket alone.
9. Append to `progress.md` (date, ticket, what changed, decisions, gotchas). Every problem
   also goes into `docs/harness/retro-log.md`.
10. Commit on verify's own exit code: one commit per ticket, `"<ticket id>: <summary>"`.
    Never `verify.sh | tail && git commit`, because the pipe hides the exit code.
11. Stop. Don't start the next ticket in the same context.
- **Stuck after 2 real attempts:** set `status: blocked`, add a `## Blocked` section with
  what you tried, commit and stop.
- **Orchestration (`/feature`):** a fresh subagent per ticket, then the spec-reviewer after
  each slice. On FAIL, a new implementer gets the findings, with at most 2 retries before the
  ticket is blocked and the human told. Parallel only for disjoint files (worktrees).
- **Autonomy:** interactive = level 3 (the human reviews every diff). `scripts/loop.sh` =
  level 4 (headless), only where the spec and tests are strong. **Never level 4 for money,
  auth or tenant-isolation tickets.**

### Phase 5: Verify (per feature, then the whole branch before release)
- `code-review` (standards + spec axes) and `/security-review`.
- **spec-reviewer** (read-only): diff vs ACs, test integrity, scope creep, invariants.
- **evaluator** (read-only, black-box): starts the real app, exercises every AC (happy path,
  ≥ 2 edge cases, the error shape, a wrong-role/other-tenant attempt) and checks the logs.
  "Mostly works" counts as FAIL.
- An evaluator FAIL becomes new `ready-for-agent` tickets → back to Phase 4.
- Every finding is fixed with a regression test, or recorded in `tech-debt.md` with a trigger.
- **Gate:** all ACs pass against the running app; no review finding left open.

### Phase 6: Learn (after every feature, and whenever the agent slips)
- `/retro <what went wrong>`, choosing the cheapest durable fix:
  1. **Sensor** (best): a test, lint rule, architecture test, verify.sh check or hook.
  2. **Guide**: one line in AGENTS.md (Invariants/Never) or a note in the docs.
  3. **Prompt**: change a command or agent file.
- Log it in `docs/harness/retro-log.md`: index row `R# | date | phase/feature | problem | kind
  | permanent fix | layer`, plus a details block (Problem / Why / How it was tackled /
  Permanent fix). Kinds: design, constraint, agent mistake, bug, test design, harness gap,
  doc rot, env, weak test.
- **Gate:** the fix is actually in place. Guide lines must stop real mistakes; delete lines
  that no longer do. Keep AGENTS.md ≲ 80 lines.

### Phase 7: Ship
- Update the README: features, live link, config table, how to test, demo accounts, links
  into `docs/`.
- **Verify the real artifact:** a clean clone/extract → install → build → boot → smoke. For a
  hosted app: deploy, then run smoke + E2E **against the live URL**.
- Ask the human before opening a PR or submitting. Summarise the slices, reviewer verdicts
  and evaluator verdict.

---

## 3. The harness: what each piece enforces, and what to ADAPT

| Piece | Runs | Enforces | ADAPT per stack |
|---|---|---|---|
| `.claude/hooks/guard_tests.py` | PreToolUse (Edit/Write/Bash) | Blocks adding skip/only markers and deleting test files (exit 2) | Skip regex + test-path regex for the test framework |
| `.claude/hooks/post_edit_lint.py` | PostToolUse (Edit/Write) | Syntax/type check → auto-fix → format → reports leftover lint errors to the agent | Source dirs, file extensions, linter/formatter commands |
| `.claude/hooks/stop_verify.py` | Stop | The agent can't end a turn while verify is RED. Skips if the source fingerprint matches the last green run. Max 2 blocks per session, then escalates. Exit 3 = "run init.sh", said once | Fingerprinted dirs + extensions |
| `scripts/verify.sh` | Everywhere | Lint, format check, type check, migrations committed, architecture rules, docs match repo, plan valid, tests → `verify: GREEN/RED`; `--quick` skips tests | Steps for the stack |
| `scripts/git-hooks/pre-commit` | `git commit` | verify.sh on an exported snapshot of the **staged** index, not the working tree | Ignored dirs to symlink in (e.g. `node_modules`) |
| `scripts/plan.py` | In verify + by agents | Frontmatter schema, id = folder-NN, ACs exist in the spec, deps exist, resolved tickets have resolved deps, every AC covered | None (stdlib Python) |
| `scripts/check_docs.py` | In verify | Dead backticked paths/links in agent docs, claimed framework version ≠ installed, guide over budget, missing frontmatter in commands/agents | GUIDES list, version source |
| Architecture test | In verify (tests) | Layer rules (e.g. UI never imports the DB; route handlers never write directly). Failure messages say what to do instead | Layers of the project |
| `.claude/agents/spec-reviewer.md` | After each slice | Skeptical, read-only: CRITERIA (code + test per AC) / TEST INTEGRITY / SCOPE / INVARIANTS / VERIFY. If unsure, FAIL | Invariants to check |
| `.claude/agents/evaluator.md` | After all slices | Black-box QA; never reads source to judge. Runs every AC against the real app | Start command, base URL, how to log in per role |
| `.claude/settings.json` | Always | Wires the hooks, allows verify/git read-only commands, denies `Read(.env*)` | — |

### ADAPT for this project (Next.js 16 + TypeScript + PostgreSQL on AWS Amplify)
| Piece | Python reference kit | This project (TypeScript / Next.js) |
|---|---|---|
| Skip guard | `@skip`, `pytest.mark.skip/xfail` | `it.skip`, `test.skip`, `describe.skip`, `.only`, `xit`, `xdescribe`, `test.fixme`, `test.fail` |
| Test paths | `tests/`, `test_*.py` | `*.test.ts(x)`, `*.spec.ts`, `tests/`, `e2e/` |
| Lint hook | `py_compile` → `ruff --fix` → `ruff format` | `eslint --fix` → `prettier --write` → report leftovers (`tsc` runs in verify, since it is too slow per edit) |
| verify.sh steps | ruff, framework check, "no pending migration" check, tests | `prettier --check`, `eslint`, `next typegen` + `tsc --noEmit`, "no pending migration" check, architecture rules, `check_docs.py`, `plan.py validate`, unit + integration tests (real Postgres) |
| init.sh | venv, deps, migrate | `pnpm install`, start local Postgres, run migrations, seed, `git config core.hooksPath scripts/git-hooks` |
| Exit 3 condition | framework not importable | `node_modules` missing or DB unreachable |
| Evaluator | `docker compose up`, curl | `pnpm build && pnpm start` (or the preview/live URL), drives HTTP routes **and the browser (Playwright)** with seeded demo users per role |
| Release check | clean-extract zip boot | clean clone → build in CI → CDK diff → Amplify deploy → smoke + E2E against the live URL |

---

## 4. Writing AGENTS.md (the map)

Sections in this order; keep it short and point to deeper docs:
1. One-line product description + stack + versions.
2. Commands table: setup, definition of done, fast gate, one test file, run app, smoke,
   plan status/next, new migration, seed demo data.
3. "Where things are" table → ARCHITECTURE, GLOSSARY, contract, ADRs, register, specs,
   plans, tech-debt, retro-log, PIPELINE.
4. **Invariants** (break one and a test fails), numbered, each backed by a sensor.
5. Conventions: thin transport layer / services (enforced by the architecture test), glossary
   words in code/tests/commits, every limit from env, `[added]` tags.
6. Workflow for a change (the Phase 4 loop, condensed).
7. **Never:** skip/delete/loosen tests; read/print `.env`; add infrastructure without an ADR;
   project-specific traps.

Nested AGENTS.md per area (e.g. tests): "Before writing a test" (helpers, fixtures,
`assertInvariants()` after every write scenario, `// ACn` tags) and "Pitfalls already paid
for", each linked to its retro number.

---

## 5. Testing discipline (non-negotiable)

- Tests first, watched failing. Each test names the AC it covers.
- Run tests on **the same DB engine as production** (Postgres), so constraints, locking and
  behaviour match.
- Isolate state per test: a fresh schema or transaction, a fake clock, settings overrides for
  one key only.
- After every write scenario, call an invariant checker that recomputes derived state (e.g.
  ledger balance = Σ entries; no overlapping stays).
- A test that can't fail is a bug. Mutation-check race tests against the regression that matters.
- Benchmarks and smoke tools fail loudly on any non-success response. Never report numbers
  measured on errors.
- Query-plan tests for indexes that matter. A migration-chain test (empty → head).
- The spec-reviewer flags tests that prove less than the AC claims (e.g. a "cap of 100" test
  with 28 rows).
- UI: E2E tests (Playwright) for each journey's happy path, plus key edge cases and an
  accessibility check.

---

## 6. Session hygiene for agents

- Start every session with: AGENTS.md → `docs/tech-debt.md` ("pick up here") → the feature's
  `progress.md` → `git log`. Memory between contexts lives in files, not chat.
- One ticket per context. Fresh subagents for implementers and judges.
- Commit only when verify's own exit code says green. One commit per ticket. Retro fixes get
  their own commits.
- If a path, command or module changes, update AGENTS.md / ARCHITECTURE.md in the same
  commit (`check_docs.py` fails otherwise).
- If your output contradicts an ADR, say so explicitly: "Contradicts ADR-003, but worth
  reopening because…".
- Every limit and toggle comes from env, and every env var appears in the README config table.
- Production completeness outranks time hints.

---

## 7. Skills used (fallbacks in parentheses)

`/grill-with-docs` (`mattpocock-skills:grilling`, `agent-skills:interview-me`) · `/to-spec`
(`agent-skills:spec`) · `/to-tickets` (`agent-skills:plan`) · `/implement` + `tdd`
(`.claude/commands/slice.md`) · `diagnosing-bugs` on hard failures · `code-review` +
`/security-review` · `/retro`. If none are available, `.claude/commands/feature.md` runs the
whole pipeline on its own.

## 8. Commit message pattern

```
Baseline: <starter / brief as provided>
Phase 0: <harness, scaffold, verify green>
Phase 1: accept ADRs, add glossary, register added requirements, final roadmap
<ticket id>: <what it delivers>                ← one per ticket
harness: retro R<n>–R<m>, <sensor added>
code-review fixes: all N findings, with regression tests (retro R..)
```
