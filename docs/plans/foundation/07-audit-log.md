---
type: ticket
id: foundation-07
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-06]
acs: [AC11]
---

# 07 Audit log writer

## Steps
- `src/server/audit/record.ts`: `recordAudit(tx, entry)` inside the caller's `withTenant`
  transaction: actor, org, action, entity type and id, reason, request id, before/after
  passed through the logger's redaction.
- Grants: `app_rw` has `INSERT, SELECT` on `audit_log` only.
- Tests: rollback leaves no row; committed row has every field and redacted values;
  `UPDATE`/`DELETE` as `app_rw` fail (AC11).
