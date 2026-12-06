@AGENTS.md

# Claude Code notes

## Hooks (`.claude/settings.json`)
- `guard_tests.py` (PreToolUse) blocks adding skip/only/todo/fixme markers to tests and `rm`
  of test files. It reads Bash command text, so a heredoc that *contains* such text is
  blocked too: write test files with the Write tool (retro R1).
- `post_edit_lint.py` (PostToolUse) runs ESLint `--fix` + Prettier on each edited source file
  and reports leftover lint errors.
- `stop_verify.py` (Stop) runs `scripts/verify.sh` before a turn ends; RED blocks the stop
  (at most twice per session, then escalate to the human).

## Commands and agents
- `/feature <idea>`: the whole pipeline (`.claude/commands/feature.md`).
- `/slice docs/plans/<feature>`: exactly one ticket (`.claude/commands/slice.md`).
- `/retro <mistake>`: turn a mistake into a permanent fix (`.claude/commands/retro.md`).
- Judges (read-only): `spec-reviewer` after each slice, `evaluator` after a feature.
- Autonomy: never run headless (`scripts/loop.sh`) for money, auth or tenant-isolation tickets.
