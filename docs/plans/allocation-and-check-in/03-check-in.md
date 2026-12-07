---
type: ticket
id: allocation-and-check-in-03
feature: allocation-and-check-in
status: ready-for-agent
spec: docs/specs/allocation-and-check-in.md
depends_on: [allocation-and-check-in-02]
acs: [AC9, AC10, AC11]
---

# 03 Check-in: rules, keys, billing start, once (F6.1, F6.2)

## Steps
- **`checkIn`** ✱ (`allocation.checkin`): stay locked `FOR UPDATE`; only an active expected
  arrival (a hold → `INVALID_TRANSITION`, already checked in → `ALREADY_CHECKED_IN`); `rulesAck`
  must be `true`; arrival date not in the future (`VALIDATION_FAILED`), before today only with
  `stay.backdate` (`BACKDATE_NOT_ALLOWED`); the stay's period starts on the arrival date (an
  overlap on the bed → `BED_UNAVAILABLE`); `checked_in_at`, `rules_ack_at`, `keys_issued` and the
  billing start date recorded; the resident becomes `active`. Idempotency key as in ticket 02.
  Audit `stay.checked_in` (arrival date, keys, backdated).
- **Board:** the bed shows Occupied (through `staysByBed`).
- **Errors** (append): `BACKDATE_NOT_ALLOWED` (403). **Audit** (append): `stay.checked_in`.
- **UI:** "Check in" on an expected arrival in the Bed panel: arrival date (today by default; the
  date field is shown only to roles with `stay.backdate`), "The resident acknowledged the house
  rules" (shows the onboarding acceptance time when there is one), "Keys issued", and a warning
  when the ID isn't verified.
- **Tests:** `tests/db/allocation-check-in.test.ts`: AC9, AC10 (second check-in, same-key retry,
  two concurrent check-ins → one, one audit row, billing start unchanged), AC11 (warden vs owner
  backdating, overlap). Append `checkIn` to `SERVER_ACTIONS` and `stay.checked_in` to
  `AUDIT_CASES`.

## Notes
- Shared files touched: `errors.ts`, `audit/actions.ts`, `tests/db/isolation-and-audit.test.ts`
  (appends); maybe `schema.ts` (allocation block only).
- Writes `residents.status` inside the allocation transaction (`tx`); no change to
  `src/server/residents`. Billing is feature 5: create no invoice, ledger row or outbox entry.
