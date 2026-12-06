#!/usr/bin/env bash
# Fails when src/server/db/schema.ts differs from the committed migrations in drizzle/ (AC8):
# generate into a scratch copy and see whether drizzle-kit wanted a new migration.
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch="node_modules/.cache/drizzle-drift"
rm -rf "$scratch" && mkdir -p "$scratch" && cp -R drizzle/. "$scratch"/
before=$(find "$scratch" -maxdepth 1 -name '*.sql' | wc -l | tr -d ' ')

if ! out=$(node_modules/.bin/drizzle-kit generate --dialect postgresql \
  --schema ./src/server/db/schema.ts --out "./$scratch" --name drift 2>&1); then
  echo "$out"; exit 1
fi
after=$(find "$scratch" -maxdepth 1 -name '*.sql' | wc -l)
rm -rf "$scratch"

if [ "$after" -ne "$before" ]; then
  echo "Schema drift: src/server/db/schema.ts has changes with no committed migration."
  echo "Run: pnpm db:generate --name <change>  and commit the new file in drizzle/."
  exit 1
fi
echo "No drift: schema matches drizzle/ ($before migration(s))."
