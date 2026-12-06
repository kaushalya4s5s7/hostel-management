---
type: ticket
id: foundation-02
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-01]
acs: [AC5, AC6]
---

# 02 Request id and structured logger

## Steps
- `src/lib/request-id.ts`: `resolveRequestId(incoming)` keeps `^[A-Za-z0-9-]{1,64}$`, otherwise
  generates a UUID (AC5: `bad id!`, 65 characters, control characters, missing).
- `src/proxy.ts`: sets the resolved id on the forwarded request headers and on the response;
  no I/O (doc 04 §4.4). Covers pages, route handlers and 404s.
- `src/server/logger.ts`: pino JSON logger, level from env; redaction of `password`, `token`,
  `secret`, `authorization`, `cookie`, `email`, `phone` to depth 3 as `[redacted]`;
  `requestLogger()` binds the current request id read from the forwarded header (AC6).

## Notes
- Read `node_modules/next/dist/docs/` for `proxy.ts` (renamed from middleware) before writing.
- The response-header check over HTTP is in the ticket 09 Playwright suite; unit tests cover
  the resolver, the proxy function and redaction.
