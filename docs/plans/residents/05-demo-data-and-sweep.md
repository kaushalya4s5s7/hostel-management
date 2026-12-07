---
type: ticket
id: residents-05
feature: residents
status: ready-for-agent
spec: docs/specs/residents.md
depends_on: [residents-04]
acs: [AC10, AC11]
---

# 05 Demo data, isolation and audit sweep, docs

## Steps
- **Demo seed:** extend `scripts/seed-demo.ts` (idempotent, in the demo organisation only)
  with:
  - 1 property, 2 blocks, 3 room types with rates, 12 rooms and 30 beds in mixed conditions;
  - 8 residents in mixed onboarding and verification states;
  - the demo resident account linked to one of them.
  Use the inventory and residents services, or direct inserts under `withTenant`, never a
  bypass of RLS.
- **Isolation sweep:** add every residents action and the document route to
  `tests/db/isolation-and-audit.test.ts`, with audit cases for each new action.
- **Docs:** ARCHITECTURE rows (`src/server/residents`, `src/server/files`, pages, route),
  README features, demo section and config rows, doc 03 rows where behaviour differs.
- **Tests:** AC10 and AC11 (seed twice → no change).
