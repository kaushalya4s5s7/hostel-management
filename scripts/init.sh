#!/usr/bin/env bash
# One command that puts any session (human, interactive agent, headless loop) into a
# known-good environment. Agents run this first if scripts/verify.sh exits 3.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

command -v pnpm >/dev/null || { echo "init: pnpm not found (corepack enable)" >&2; exit 1; }
pnpm install --frozen-lockfile

# Commits are refused while verify.sh is red (scripts/git-hooks/pre-commit).
git config core.hooksPath scripts/git-hooks
echo "init: done. Next: scripts/verify.sh"
