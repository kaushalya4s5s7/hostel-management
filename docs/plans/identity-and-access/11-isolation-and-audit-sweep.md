---
type: ticket
id: identity-and-access-11
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-08, identity-and-access-09, identity-and-access-10]
acs: [AC15, AC20]
---

# 11 Cross-org negative tests and audit coverage for every action

## Steps
- Generated test: for every server action in this feature, a user of org A calling it with
  org B's ids → `NOT_FOUND`, and org B rows unchanged (AC15). Catalogue test covers the new
  tables (RLS enabled + forced).
- Audit coverage test: each mutation in the spec's Audit list writes exactly one row with actor,
  org, action, entity, reason (where required), request id; a scan asserts no audit row contains
  a password, code, token or TOTP secret (AC20).

## Notes
- Fix gaps found here in the owning module, not in the test.
- KD5 (docs/tech-debt.md): ending one's own session is logged but not audited; resolve it here.
- Audit action names come from `src/server/audit/actions.ts` (`AUDIT_ACTIONS`, ticket 09); every audited mutation must use a listed name.
