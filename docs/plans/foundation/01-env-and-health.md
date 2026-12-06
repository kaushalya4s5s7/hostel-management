---
type: ticket
id: foundation-01
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: []
acs: [AC1, AC2, AC3]
---

# 01 Env module and health route (tracer bullet)

The thinnest path through the stack: a validated configuration and one route handler that
answers over HTTP.

## Steps
- `src/server/env.ts`: Zod schema for the feature 0 variables (doc 09 §9.5: `DATABASE_URL`,
  `APP_ENV`, `LOG_LEVEL`, `DB_POOL_MAX`, `PAGE_SIZE`, `MAX_PAGE_SIZE`); a pure
  `parseEnv(source)` for tests and a lazily evaluated `env()` for the app. Errors name the
  variable and the rule, never the value (AC1).
- `.env.example` lists exactly the schema's keys, no values; a test compares them (AC2).
- `GET /api/health` → 200 `{"status":"ok"}`, touches nothing else (AC3); Node runtime.

## Notes
- `server-only` import in `env.ts` so a client import fails the build.
- The test for AC3 calls the route handler directly with `DATABASE_URL` pointing at a closed
  port; the HTTP check comes with Playwright in ticket 09.
