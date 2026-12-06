---
type: ticket
id: foundation-05
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-04]
acs: [AC4, AC8]
---

# 05 Database, migrations and readiness

## Steps
- `compose.yaml` with `postgres:16`; `drizzle.config.ts`; `src/server/db/` client (`pg` pool,
  max `DB_POOL_MAX`) and schema with `organizations`.
- First migration in `drizzle/`; `pnpm db:migrate` applies it to an empty database (AC8).
- `scripts/verify.sh`: exit 3 when the test database is unreachable; a drift step that fails
  when `drizzle-kit generate` would produce a new migration (AC8).
- `GET /api/ready`: `select 1` with a 3 s timeout → 200 / 503 bodies of doc 03 §3.4, no error
  text (AC4).

## Notes
- Integration tests use a dedicated test database (`hostel_test`); each test file runs in a
  transaction or truncates what it created.
