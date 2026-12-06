#!/usr/bin/env bash
# Headless "Ralph-style" loop: one fresh Claude context per feature slice, with
# the ticket files' frontmatter + progress.md as the only memory between iterations.
#
#   scripts/loop.sh docs/plans/<feature>        (max 10 iterations by default)
#   MAX_ITER=20 scripts/loop.sh docs/plans/<feature>
#
# Use this only for well-specified, well-tested work (autonomy level 4). Review the
# resulting commits before you merge.
set -euo pipefail
PLAN_DIR="${1:?usage: scripts/loop.sh docs/plans/<feature>}"
MAX_ITER="${MAX_ITER:-10}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -d "$PLAN_DIR" ] || { echo "no plan directory $PLAN_DIR" >&2; exit 1; }

remaining() { python3 "$ROOT/scripts/plan.py" remaining "$PLAN_DIR"; }
ready() { python3 "$ROOT/scripts/plan.py" next "$PLAN_DIR" >/dev/null; }

for i in $(seq 1 "$MAX_ITER"); do
  left="$(remaining)"
  echo "== iteration $i: $left slice(s) left =="
  [ "$left" -eq 0 ] && { echo "all tickets resolved"; exit 0; }
  ready || { echo "$left ticket(s) left but none is ready (blocked or waiting on a human)" >&2; exit 1; }
  claude -p --permission-mode acceptEdits "$(cat <<PROMPT
You are one iteration of a headless build loop. Follow .claude/commands/slice.md exactly
for the plan directory $PLAN_DIR. Do exactly ONE ticket, then stop.
PROMPT
)"
done
echo "hit MAX_ITER=$MAX_ITER with $(remaining) ticket(s) left; a human should look" >&2
exit 1
