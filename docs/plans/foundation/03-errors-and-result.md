---
type: ticket
id: foundation-03
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-02]
acs: [AC7]
---

# 03 Result type and error envelope

## Steps
- `src/server/errors.ts`: `Result<T>`, the error codes of doc 03 §3.2, `AppError`.
- `action(schema, fn)`: parses input with Zod (`VALIDATION_FAILED` + `fieldErrors`), maps
  `AppError` to its code, anything else to `INTERNAL` with a generic message, and logs the
  detail with the request id.
- `route(fn)`: the same for route handlers, returning `{"error":{"code","message"}}` with the
  matching HTTP status (500 for `INTERNAL`).

## Notes
- No business module yet; tests use a throwaway action defined in the test file.
