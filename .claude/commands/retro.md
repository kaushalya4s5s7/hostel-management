---
description: Turn an agent mistake into a permanent harness fix (Hashimoto's "engineer the harness" rule).
argument-hint: <what went wrong>
---

Mistake: $ARGUMENTS

Pick the cheapest durable fix, from most to least preferred:
1. A deterministic sensor: a test, an ESLint rule, a dependency-cruiser rule
   (`.dependency-cruiser.cjs`), a check in scripts/verify.sh, or a hook in .claude/hooks/.
2. A guide: one line in AGENTS.md under "Never" or "Invariants", or a note in the relevant docs/ file.
3. A change to an agent prompt in .claude/agents/ or .claude/commands/.

Rules: an AGENTS.md line has to stop a mistake the model actually makes, so delete any line
that no longer does. Keep AGENTS.md under about 80 lines of its own content. Show me the diff for the fix and
log it in docs/harness/retro-log.md (index row + details block: Problem / Why / How it was
tackled / Permanent fix).
