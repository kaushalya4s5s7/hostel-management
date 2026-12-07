---
type: ticket
id: allocation-and-check-in-02
feature: allocation-and-check-in
status: ready-for-agent
spec: docs/specs/allocation-and-check-in.md
depends_on: [allocation-and-check-in-01]
acs: [AC4, AC5, AC8]
---

# 02 Assign a bed, one winner under concurrency, cancel (F3.2, F3.4, F6.2)

## Steps
- **`assignBed`** ✱ (`allocation.manage`): expected arrival from a start date (today or later in
  the property's time zone), monthly rate, deposit (paise ≥ 0) and billing cycle; bed lock,
  `bedAllocatable`, stale holds expired, the resident's own live hold on the bed closed and
  remembered; exclusion violations mapped by constraint name: bed → `BED_UNAVAILABLE`, resident →
  `RESIDENT_HAS_STAY`. The idempotency key is stored with a unique constraint (ADR-008); a retry
  returns the first result without a second row or audit row. Resident stays `prospect`;
  preferred property set to the bed's. Audit `stay.assigned` with the rate snapshot.
- **`cancelAllocation`** (`allocation.manage`): a live hold or an expected arrival, reason
  required; status `cancelled` with the reason; checked-in → `ALREADY_CHECKED_IN`; cancelled,
  expired or ended → `INVALID_TRANSITION`. Audit `stay.cancelled`.
- **Errors** (append): `RESIDENT_HAS_STAY`, `ALREADY_CHECKED_IN`. **Audit** (append):
  `stay.assigned`, `stay.cancelled`.
- **UI:** in the Bed panel, "Assign" (rate and deposit pre-filled from the room type's current
  rate card via `currentRate`, shown in rupees, sent in paise; cycle select) and "Cancel" with a
  reason dialog; the conflict message tells the user to pick another bed and keeps the input.
- **Tests:** `tests/db/allocation-assign.test.ts`: AC4, AC8, and AC5's three races (ten residents
  → one bed, one resident → ten beds, hold vs assign) with `Promise.allSettled` on separate pool
  connections, asserting one success, the losers' codes, one active row and the audit count.
  Append both actions to `SERVER_ACTIONS` and both audit cases to `AUDIT_CASES`.

## Notes
- Shared files touched: `schema.ts` (idempotency key column, same allocation block), `drizzle/`,
  `errors.ts`, `audit/actions.ts`, `tests/db/isolation-and-audit.test.ts` (all appends).
- Concurrency tests need real parallel connections: keep `VITEST_MAX_WORKERS=2` and a pool large
  enough for ten clients in this file only.
