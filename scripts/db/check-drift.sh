#!/usr/bin/env bash
# Fails when the Drizzle schema differs from the committed migrations in drizzle/ (AC8).
# Generates into a scratch copy and passes ONLY on drizzle-kit's explicit "No schema changes":
# drizzle-kit exits 0 on compile errors and on rename/drop prompts it can't show without a TTY,
# so any other outcome is treated as drift (tests/harness/drift-check.test.ts).
#
# DRIFT_SCHEMA overrides the schema path (tests only).
set -uo pipefail
cd "$(dirname "$0")/../.."

schema="${DRIFT_SCHEMA:-./src/server/db/schema.ts}"
mkdir -p node_modules/.cache
scratch="$(mktemp -d node_modules/.cache/drizzle-drift.XXXXXX)"
trap 'rm -rf "$scratch"' EXIT
cp -R drizzle/. "$scratch"/

out=$(node_modules/.bin/drizzle-kit generate --dialect postgresql \
  --schema "$schema" --out "./$scratch" --name drift 2>&1 </dev/null)

if grep -q "No schema changes" <<<"$out"; then
  echo "No drift: schema matches drizzle/."
  exit 0
fi
echo "Schema drift (or a drizzle-kit error): src/server/db/schema.ts does not match drizzle/."
echo "Run: pnpm db:generate --name <change>  and commit the new file in drizzle/."
echo "--- drizzle-kit output ---"
echo "$out" | tail -n 20
exit 1
