---
type: ticket
id: foundation-04
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-03]
acs: [AC12, AC13]
---

# 04 Clock and pagination

## Steps
- `src/server/adapters/clock.ts`: `Clock` interface (`now()`), `systemClock`, `fakeClock(at)`
  with `set`/`advance`.
- `src/lib/dates.ts`: `propertyDate(instant, timeZone = "Asia/Kolkata")` → `YYYY-MM-DD`
  (AC12 boundary: 18:29:59Z vs 18:30:00Z).
- `src/lib/pagination.ts`: `parsePagination(params, limits)`: default 20, clamp to 100, reject
  zero, negative, non-integer with `VALIDATION_FAILED` (AC13). Limits come from env.
