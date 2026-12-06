# Progress: foundation

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-06 | — | Spec drafted (`docs/specs/foundation.md`), awaiting human approval |
| 2026-12-06 | — | Spec approved by the human; tickets 01–11 written, `plan.py validate` clean |
| 2026-12-06 | foundation-01 | `src/server/env.ts` (Zod 4, messages name the rule never the value), `.env.example`, README config table, `GET /api/health` per request via `connection()`. Gotchas: `server-only` is aliased to a stub in Vitest; `next.config` still has Cache Components on until ticket 08 (R6); `.env.example` must be written from the shell until R5 is settled |
| 2026-12-06 | foundation-01 (review) | spec-reviewer FAIL → fixed: URL must have a host, strict decimal integers, rule label for the page-size refine, leak test over every key, env validated in `register()` with explicit exit (R7), exact version pins |
| 2026-12-06 | foundation-02 | `src/lib/request-id.ts`, `src/proxy.ts` (matcher excludes `_next/static`, `_next/image`, favicon), `src/server/logger.ts` (pino, ISO time, `message` key, redaction depth 3 incl. inside `err`), `requestLogger()` falls back outside a request. Checked by hand over HTTP: echo, replace, 404 carries an id. Proxy tests read the forwarded header via `x-middleware-request-*` (Next internal; the E2E in ticket 09 covers it end to end) |
| 2026-12-06 | foundation-03 | `src/server/errors.ts`: `Result<T>`, code → status table (features add conflict / plan-limit codes there), `AppError`, `action(schema, fn)`, `route(fn)`; Next.js control flow rethrown (`unstable_rethrow`, mutation-checked). Doc 03 §3.6 aligned with the spec's nested envelope (it had a flat shape) |
| 2026-12-06 | foundation-04 | `Clock` adapter (system/fake, fresh `Date` per call), `propertyDate()` via `Intl` (no date library needed yet; `date-fns` + `@date-fns/tz` arrive with billing), `parsePagination()` (offset pages; throws `ZodError` so `src/lib` stays pure, mapped to 400 by `route()`/`action()`) |
| 2026-12-06 | foundation-02 (review) | spec-reviewer PASS with should-fixes → fixed: pino path redaction replaced by `src/lib/redact.ts` (case-insensitive, compound names, arrays transparent, errors under any key keep message/stack, bounded depth, cycles). Gotcha: pino 10 resets `formatters.bindings` on every child, so `createLogger` wraps `child()` to redact bindings |
| 2026-12-06 | foundation-05 | `compose.yaml` (postgres:16-alpine on 127.0.0.1:5433; `hostel` + `hostel_test`), Drizzle 0.45 + pg 8.23, `organizations` (slug format + non-blank name checks), migration `0000_organizations`, `checkDatabase()` with hard deadline, readiness service + thin `/api/ready`, Vitest global setup resets and migrates `hostel_test` every run (AC8), `verify.sh`: drift step (generate into a scratch copy) and exit 3 when the test DB is down. Layer rule caught route → db; fixed with `src/server/health`. Checked by hand: ready 200 → stop DB → 503 in 12 ms, health 200, reason logged. Next: ticket 06 switches the app to `app_rw` (today `DATABASE_URL` may be the superuser locally) |
