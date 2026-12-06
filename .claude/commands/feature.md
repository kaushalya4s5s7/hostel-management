---
description: Full harness pipeline. Grill, spec, slice plan, build each slice with review, black-box evaluate, PR.
argument-hint: <short feature idea>
---

Feature idea: $ARGUMENTS

Run these phases in order. Do not skip a gate. Stop and ask the human where marked HUMAN.

## 1. Intent: grill
Use the `mattpocock-skills:grilling` skill. If it is not installed, use `agent-skills:interview-me`.
Interview me one question at a time until an implementer could build this without
asking a single question. Read docs/design/01-requirements.md, docs/design/03-api-contract.md and
docs/decisions/08-decisions.md first so you don't ask things the docs already answer.

## 2. Spec
Write `docs/specs/<feature-slug>.md` from `docs/harness/spec-template.md` (keep `status: draft`). It covers what
and why, not how. Every acceptance criterion must be testable by a Vitest test (real
Postgres) or by driving the app (HTTP or Playwright). If the work changes an architectural decision, append an ADR to docs/decisions/08-decisions.md.
HUMAN: show me the spec and wait for approval, then set `status: approved` and `approved_on`.

## 3. Slice plan
Use `/to-tickets` on the approved spec (or write the files yourself). Create one ticket per
vertical slice in `docs/plans/<feature-slug>/NN-<slug>.md` from `docs/harness/ticket-template.md`,
with `status: ready-for-agent`, `depends_on` edges and the `acs` it covers, plus an empty
a progress.md handoff log. `python3 scripts/plan.py validate` must pass: every AC of the spec is covered.

## 4. Build: one slice at a time
Until `python3 scripts/plan.py next docs/plans/<feature-slug>` prints nothing, dispatch a fresh subagent with this instruction:
"Follow .claude/commands/slice.md for docs/plans/<feature-slug>". Run independent slices in
parallel only if they touch disjoint files (use git worktrees). After each slice:
- dispatch the `spec-reviewer` agent on that slice's commit.
- FAIL: send the findings back to a fresh implementer subagent. Allow at most 2 retries per
  ticket, then set its `status: blocked` with the reason and tell me.

## 5. Evaluate
When all slices pass, dispatch the `evaluator` agent with the spec path.
FAIL: turn each failed criterion into a new `ready-for-agent` ticket and go back to phase 4.

## 6. Ship
Run `/code-review` and `/security-review` on the branch diff and fix any blockers. Deploy to Amplify and run
smoke + E2E against the deployed URL.
HUMAN: summarise the slices, the reviewer verdicts and the evaluator verdict, and ask
before opening a PR.

## 7. Retro
Run `/retro` for anything that went wrong during this feature.
