---
type: ticket
id: allocation-and-check-in-06
feature: allocation-and-check-in
status: ready-for-agent
spec: docs/specs/allocation-and-check-in.md
depends_on: [allocation-and-check-in-05]
acs: [AC16, AC17, AC18]
---

# 06 Permission matrix, read-only, isolation sweep, demo stays, docs

## Steps
- **Permissions:** `tests/db/allocation-permissions.test.ts`: every role × the five actions
  (owner/admin/warden allowed in scope; accountant and maintenance `FORBIDDEN`; resident
  `FORBIDDEN`/`NOT_FOUND`; a warden scoped to P1 on P2's bed, stay or resident → `NOT_FOUND`;
  `stay.backdate` owner/admin only). The board renders state badges without allocation controls
  for accountant and maintenance.
- **Read-only:** append the five actions to `tests/db/read-only.test.ts` (`ORG_READ_ONLY`,
  nothing changes).
- **Isolation and audit:** check `SERVER_ACTIONS` and `AUDIT_CASES` are complete for the feature
  (tickets 01–04 appended them), that each case's audit row is complete (actor, role, entity,
  property, reason where required), and that `stays` is in the RLS catalogue check.
- **Demo:** extend the demo seed (a new `seedDemoStays` in `src/server/allocation/demo.ts`, called
  from `scripts/seed-demo.ts` after `seedDemoResidents`): on DEMO-1, one live hold, two expected
  arrivals and several checked-in stays (one of them the demo resident's, one reached by a
  transfer), direct inserts under `withTenant` like residents-05 (no per-row audit). Idempotent.
  Test in `tests/db/demo-residents.test.ts` or a new `tests/db/demo-stays.test.ts` (AC18).
- **Docs:** ARCHITECTURE rows (`src/server/allocation`, the allocation actions file, the stays
  seam now real); README features and demo section; doc 03 §3.3 rows and §3.6 codes as the spec's
  deltas (`RESIDENT_HAS_HOLD`, `INVALID_TRANSITION` on cancel/check-in/transfer, hold returns a
  live hold); doc 09 §9.5 `HOLD_HOURS` row → "per-property `hold_hours`, no env variable" (if the
  human confirms); doc 01 §1.6 register entry for `RESIDENT_HAS_HOLD` **[added]**; close TD25 in
  `docs/tech-debt.md`.

## Notes
- Shared files touched: `tests/db/read-only.test.ts`, `tests/db/isolation-and-audit.test.ts`,
  `scripts/seed-demo.ts` (one call added), `ARCHITECTURE.md`, `README.md`,
  `docs/design/03-api-contract.md`, `docs/design/01-requirements.md`,
  `docs/roadmap/09-implementation-plan.md`, `docs/tech-debt.md`. Not touched: `permissions.ts`,
  `nav-items.ts`, `env.ts`.
- `demo.test.ts` asserts the demo organisation's audit rows have a null actor: the stay seed
  writes no audit row of its own (residents-05 decision).
