#!/usr/bin/env bash
# The single "definition of done" gate. Hooks, the pre-commit hook, the /feature pipeline,
# the headless loop and CI all call this script, so there is exactly one notion of "green".
#
#   scripts/verify.sh          full gate
#   scripts/verify.sh --quick  everything except tests
#
# Exit codes: 0 green, 1 a check failed, 3 environment not initialised (run scripts/init.sh,
# or start the test database: docker compose up -d --wait)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BIN="$ROOT/node_modules/.bin"

if [ ! -x "$BIN/next" ] || [ ! -x "$BIN/vitest" ]; then
  echo "verify: node_modules missing. Run scripts/init.sh first." >&2
  exit 3
fi

fail=0
step() {
  local name="$1"; shift
  local out
  if out="$("$@" 2>&1)"; then
    echo "ok    $name"
  else
    echo "FAIL  $name"
    echo "$out" | tail -n 60 | sed 's/^/      /'
    fail=1
  fi
}

step "format (prettier)"          "$BIN/prettier" --check --log-level warn .
step "lint (eslint)"              "$BIN/eslint" --max-warnings 0 .
step "route types (next typegen)" "$BIN/next" typegen
step "types (tsc)"                "$BIN/tsc" --noEmit
step "architecture rules"         "$BIN/depcruise" --config .dependency-cruiser.cjs src
step "agent docs match repo"      python3 scripts/check_docs.py
step "specs and tickets valid"    python3 scripts/plan.py validate
step "migrations match schema"    scripts/db/check-drift.sh

if [ "${1:-}" != "--quick" ]; then
  if ! node scripts/db/ping.mjs; then
    echo "verify: test database unreachable. Run: docker compose up -d --wait" >&2
    echo "verify: NOT INITIALISED"
    exit 3
  fi
  step "tests (vitest)" "$BIN/vitest" run
fi

if [ $fail -eq 0 ]; then echo "verify: GREEN"; else echo "verify: RED"; fi
exit $fail
