---
type: spec
feature: allocation-and-check-in
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/allocation-and-check-in/
adrs: [ADR-005, ADR-007, ADR-008]
requirements: [F3.1, F3.2, F3.3, F3.4, F6.1, F6.2, F6.3, N2, N4, N5, N7]
---

# Spec: Allocation and check-in

## Problem and why now
Beds and residents exist, but nothing connects them: the occupancy board shows every bed as
vacant, and billing (feature 5) has no stay, rate or start date to invoice. Operators today
track who sleeps where in a register or a spreadsheet, and two staff members can promise the
same bed. PRD FR-03 and FR-06: reserve a bed with an expiry, assign a resident with an agreed
rate, transfer with an effective date, reason and price change, cancel an arrival, and confirm
check-in (rules, keys, billing start), with history kept. PRD §15 KPI: zero double allocation.
Fixed when two staff members racing for one bed always get exactly one winner, the board shows
reserved and occupied beds, and a checked-in stay carries the start date and rate billing will
read.

## Scope
- **In:**
  - stays (holds, expected arrivals, occupancy) with the two exclusion constraints of
    invariant 1 (ADR-007);
  - hold with expiry, assign, cancel, check-in, transfer;
  - lazy hold expiry (no scheduler needed for correctness);
  - the board's Reserved and Occupied states, and the inventory refusals that depend on stays
    (`BED_OCCUPIED`, `HAS_ACTIVE_STAYS`; closes TD25);
  - the stay history on the resident's detail page;
  - the resident's own bed on the portal home;
  - demo stays in the demo organisation.
- **Out (explicitly):**
  - invoices, deposit invoices, proration and the ledger (feature 5 and 6). Check-in only
    records what billing will read.
  - notice, checkout, physical exit and deposit settlement (feature 7). A stay stays open-ended
    until then.
  - a rate change without a change of bed (a later billing adjustment, feature 5).
  - future-dated transfers: reserve the target bed with a hold, and transfer on the day.
  - an arrivals list or dashboard (feature 10); the daily job that tidies expired holds (the
    job runner, feature 5).
  - sending the portal invitation automatically at check-in (the outbox comes with feature 5;
    staff use the existing "Invite to portal").

## Behaviour (what, not how)
Headings follow the PRD capability split; the tickets do too. Every action below is a server
action with `allocation.manage` (hold, assign, cancel, transfer) or `allocation.checkin`
(check-in): owner, admin and warden in their property scope (doc 03 §3.5). Accountant,
maintenance and resident hold neither. Every write is refused with `ORG_READ_ONLY` while the
subscription is read-only (both permissions are classified `write` already).

**Words (GLOSSARY):** a *hold* reserves a bed until `hold_expires_at`; an *expected arrival* is
an assigned stay not yet checked in (bed state Reserved); *occupancy* is a checked-in active
stay (bed state Occupied). A reservation is never occupancy (F6.2).

**Who can be allocated where:** the caller must see both the resident and the bed (property
scope). After a hold, an assignment or a transfer, the resident's preferred property becomes
the bed's property, so the resident's scope follows their bed (residents spec, Decisions).

**F3.1: hold** (`holdBed`: residentId, bedId, startDate, hours?)
- The bed must be allocatable (`bedAllocatable`: ready, not archived, property active), else
  `BED_NOT_SELLABLE`. The start date is today or later in the property's time zone.
- The hold lasts `hours` (1–720) or, by default, the property's hold policy (`hold_hours`,
  default 48, feature 2). `hold_expires_at` = now + that.
- A bed with a live hold or a stay overlapping the start date → `BED_UNAVAILABLE`.
- A resident has at most one live hold → `RESIDENT_HAS_HOLD` **[added]**. A resident with a
  stay may hold another bed (the target of a later transfer, PRD transfer journey).
- Holding the same bed for the same resident again while the hold is live returns that hold
  unchanged (a double click is harmless).
- **Expiry:** a hold whose `hold_expires_at` ≤ now is vacant for every reader (board, counts,
  refusals). The next write that touches the bed marks it `expired` in its own transaction and
  names it in its audit row. No job is needed for correctness (ADR-007, P39).

**F3.2: assign** (`assignBed` ✱: residentId, bedId, startDate, monthlyRatePaise, depositPaise,
billingCycle, idempotencyKey)
- Creates an expected arrival from `startDate` (today or later), with a snapshot of the agreed
  monthly rate, deposit (integer paise ≥ 0) and billing cycle (monthly, quarterly, semester,
  annual). The form pre-fills the rate and deposit from the room type's current rate card.
- The bed must be allocatable (`BED_NOT_SELLABLE`). Another stay or another resident's live
  hold on the bed → `BED_UNAVAILABLE` ("This bed was just taken. Pick another bed.").
- The same resident's live hold on that bed is closed by the assignment, which remembers it.
- A resident with an active stay → `RESIDENT_HAS_STAY`.
- The resident stays a `prospect` until check-in.
- A retry with the same `idempotencyKey` returns the first result and writes nothing more.

**F3.4: one winner** (invariant 1)
- The database, not the code, refuses a second active stay or live hold on a bed for
  overlapping dates, and a second active stay for a resident (two exclusion constraints,
  ADR-007), whatever path writes the row.
- The loser of a race gets `BED_UNAVAILABLE` (bed) or `RESIDENT_HAS_STAY` (resident) and its
  transaction leaves nothing behind.
- Allocation and a change of bed condition can't interleave: blocking or archiving a bed with
  a live hold or stay → `BED_OCCUPIED`; archiving a property with one → `HAS_ACTIVE_STAYS`;
  allocating a blocked bed → `BED_NOT_SELLABLE`.

**F6.2: cancel** (`cancelAllocation`: stayId, reason)
- Cancels a live hold or an expected arrival, with a required reason. The bed is free at once.
- The record is kept (status `cancelled`, the reason, who and when), so a cancelled arrival
  stays auditable and in the resident's history.
- A checked-in stay → `ALREADY_CHECKED_IN` (that is a checkout, feature 7). A stay already
  cancelled, expired or ended → `INVALID_TRANSITION`.

**F6.1: check-in** (`checkIn` ✱: stayId, arrivalDate, rulesAck, keysIssued, idempotencyKey)
- Confirms the physical arrival of an expected arrival:
  - `rulesAck` must be true: staff confirm the resident acknowledged the house rules (the form
    shows when the resident accepted them during onboarding, if they did);
  - `keysIssued` records whether keys were handed over (yes or no);
  - the arrival date is today or, with `stay.backdate` (owner, admin), an earlier date; never a
    future date.
- After check-in the stay is occupancy: the bed shows **Occupied**, the resident becomes
  `active`, and the stay starts on the arrival date.
- **What billing will read** (feature 5): the billing start date (= the arrival date), the
  monthly rate, the deposit and the billing cycle on the stay. None of them changes after
  check-in; a different rate comes only with a transfer.
- Check-in happens once (F6 AC): a second check-in → `ALREADY_CHECKED_IN`; a retry with the
  same key returns the first result. A hold can't be checked in (`INVALID_TRANSITION`): assign
  it first.
- Backdating without `stay.backdate` → `BACKDATE_NOT_ALLOWED` (403).
- Verified documents are not required: the page warns when the ID isn't verified yet, and the
  operator decides (PRD admission journey: "verify actual arrival").

**F3.3: transfer** (`transferResident` ✱: stayId, toBedId, effectiveDate, reason, newRatePaise?,
idempotencyKey)
- Moves a checked-in resident to another bed, in this or another property the caller sees, in
  one transaction:
  - the old stay ends on the effective date (its period becomes `[start, effectiveDate)`), its
    rate and start untouched, so everything billed before stays as it was (F3 AC);
  - a new checked-in stay starts on the effective date on the new bed, linked to the old one,
    with the new rate (or the old one when none is given) and the old deposit and cycle;
  - the old bed's condition becomes `cleaning` (PRD transfer journey: inspect the old bed);
  - a live hold of the same resident on the target bed is closed by the transfer.
- The old stay closes only if the new one is created (F3.4). Target taken, or lost to a racing
  assignment → `BED_UNAVAILABLE`, and the old stay, the old bed and the audit log are untouched.
- Rules:
  - the reason is required;
  - the effective date is after the old stay's start and not after today, else
    `EFFECTIVE_DATE_INVALID`; before today needs `stay.backdate`, else
    `BACKDATE_NOT_ALLOWED`;
  - only a checked-in stay can be transferred (`INVALID_TRANSITION`): an expected arrival is
    cancelled and assigned again;
  - the target must be allocatable (`BED_NOT_SELLABLE`) and another bed (`VALIDATION_FAILED`).

**Occupancy board** (feature 2's board, now fed by stays)
- Reserved = a live hold or an expected arrival; Occupied = a checked-in stay; an expired hold
  shows Vacant. Precedence stays as `bedState` defines it (blocked, occupied, maintenance,
  cleaning, reserved, vacant).
- Every staff role with `property.view` sees the states (maintenance and accountant included);
  the board shows no resident names.

**F6.3: stay history** (`resident.view`: owner, admin, warden, accountant in scope)
- The resident's detail page lists every stay and hold, newest first: property, room, bed,
  kind, status, dates, rate, deposit, cycle, check-in details, and the reason of a cancel or
  transfer, with a transfer's old and new stay linked.
- Staff with `allocation.manage` see the actions that apply to the current record (hold,
  assign, cancel, check in, transfer); others see the history only.

**Resident portal (FR-15 "room details", first part)**
- The portal home shows the resident's own expected arrival ("Your bed from 12 Jan") or
  current bed (property, room, bed, since when, monthly rate, cycle) in place of the
  placeholder. A hold is internal and isn't shown.
- A resident never sees another resident's stay (`NOT_FOUND`).

**Audit** (one row per action, in its transaction): `stay.held`, `stay.assigned`,
`stay.cancelled` (reason), `stay.checked_in` (arrival date, keys, backdated or not),
`stay.transferred` (reason, both beds, both rates, effective date). A hold expired lazily is
named in the row of the action that expired it. `AUDIT_ACTIONS` gains the five actions.

**Errors** (deltas against doc 03 §3.3/§3.6): `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`,
`RESIDENT_HAS_STAY`, `RESIDENT_HAS_HOLD` **[added]**, `ALREADY_CHECKED_IN`,
`EFFECTIVE_DATE_INVALID` (409); `BACKDATE_NOT_ALLOWED` (403). `cancelAllocation` also answers
`INVALID_TRANSITION`; `checkIn` and `transferResident` too (a hold, a stay not checked in).

## Acceptance criteria
- AC1: (F3.1) A warden in scope holds a ready, vacant bed for a visible resident → the bed is
  Reserved on the board, the hold expires after the property's `hold_hours` (or the given
  `hours`), and `stay.held` is audited; holding the same bed for the same resident again returns
  the same hold with no new row or audit; a second live hold for that resident on another bed →
  `RESIDENT_HAS_HOLD`; a start date before today → `VALIDATION_FAILED`.
- AC2: (F2.3, F2 AC) Holding or assigning a blocked, maintenance, cleaning or archived bed, or a
  bed of an archived property → `BED_NOT_SELLABLE`, and nothing is written.
- AC3: (F3.1 expiry, fake clock) One millisecond before `hold_expires_at` the bed is Reserved and
  another resident's hold or assign → `BED_UNAVAILABLE`; at `hold_expires_at` the board shows the
  bed Vacant, another resident's hold or assign succeeds, the old hold becomes `expired`, and the
  winning action's audit row names it; no scheduler runs.
- AC4: (F3.2) Assigning with a start date, rate, deposit and cycle creates an expected arrival:
  the bed is Reserved, the resident is still `prospect`, the stay keeps the rate snapshot, and
  `stay.assigned` is audited; assigning over the resident's own live hold on that bed closes the
  hold; another resident's live hold → `BED_UNAVAILABLE`; a retry with the same idempotency key
  returns the same stay with one row and one audit row.
- AC5: (F3.4, invariant 1, concurrency) Ten parallel assignments of ten residents to one bed →
  exactly one succeeds and nine get `BED_UNAVAILABLE`; ten parallel assignments of one resident
  to ten beds → exactly one succeeds and nine get `RESIDENT_HAS_STAY`; a hold and an assignment
  racing for one bed → one winner; afterwards the bed has one active stay or hold and no partial
  rows or audit rows exist.
- AC6: (invariant 1, database) Inserting, as `app_rw` inside `withTenant` and bypassing the
  services, a second active stay or hold overlapping on one bed, or a second active stay for one
  resident, fails with an exclusion violation; non-overlapping periods and cancelled, expired or
  ended rows don't conflict.
- AC7: (F2.3 race, TD25) A bed with a live hold or stay can't be blocked or archived
  (`BED_OCCUPIED`) and its property can't be archived (`HAS_ACTIVE_STAYS`); after a cancel or an
  expiry they can; a block racing an assignment on one bed never lets both succeed (one gets
  `BED_NOT_SELLABLE` or `BED_OCCUPIED`). The stays mock in `conditions.test.ts` is gone.
- AC8: (F6.2) Cancelling a live hold or an expected arrival with a reason frees the bed (Vacant),
  keeps the record as `cancelled` with its reason in the resident's history, and audits
  `stay.cancelled`; no reason → `VALIDATION_FAILED`; a checked-in stay → `ALREADY_CHECKED_IN`;
  a stay already cancelled, expired or ended → `INVALID_TRANSITION`.
- AC9: (F6.1) Checking in an expected arrival today with the rules acknowledged and keys issued
  → the bed is Occupied, the resident is `active`, the stay records the billing start date (the
  arrival date), monthly rate, deposit and cycle, and `stay.checked_in` is audited; `rulesAck`
  false or missing → `VALIDATION_FAILED`; a future arrival date → `VALIDATION_FAILED`; checking
  in a hold → `INVALID_TRANSITION`.
- AC10: (F6 AC "once") A second check-in of the same stay → `ALREADY_CHECKED_IN`; a retry with the
  same idempotency key returns the first result; two concurrent check-ins → exactly one succeeds,
  with one audit row and the billing start date unchanged.
- AC11: (F6.2 backdating) A warden checking in with an arrival date before today →
  `BACKDATE_NOT_ALLOWED` and nothing changes; an owner or admin may, the stay then starts on that
  date and the audit row marks it backdated; an arrival that would overlap another stay on the
  bed → `BED_UNAVAILABLE`.
- AC12: (F3.3, F3 AC) Transferring a checked-in stay to another ready, vacant bed with an
  effective date, a reason and a new rate ends the old stay on that date with its start and rate
  unchanged, starts a checked-in stay on the new bed from that date with the new rate (the old one
  when none is given), the old deposit and cycle, linked to the old stay; the old bed shows
  Cleaning and the new one Occupied; `stay.transferred` records the reason, beds, rates and date.
  No reason → `VALIDATION_FAILED`; same bed → `VALIDATION_FAILED`; an effective date on or before
  the old start or after today → `EFFECTIVE_DATE_INVALID`; before today by a warden →
  `BACKDATE_NOT_ALLOWED`; an expected arrival → `INVALID_TRANSITION`.
- AC13: (F3.4 transfer atomicity) A transfer to a bed that is taken, or that a parallel
  assignment wins → `BED_UNAVAILABLE`, and the old stay (status, period, bed, rate), the old bed's
  condition and the audit log are unchanged; a transfer to a bed held for the same resident
  succeeds and closes that hold; a retry with the same idempotency key returns the first result.
- AC14: (F6.3, scope) The resident's detail page lists their holds and stays newest first, with
  status, dates, bed, rate and reasons, a transfer's two stays linked; an accountant sees it
  without actions; after a hold, assignment or transfer the resident's preferred property is the
  bed's property, so a warden scoped there sees them and a warden scoped only to the old property
  gets `NOT_FOUND`.
- AC15: (FR-15, own records) A resident's portal home shows their own expected arrival or current
  bed (property, room, bed, date, rate, cycle) and never a hold; a resident asking for another
  resident's stay → `NOT_FOUND`.
- AC16: (permissions, doc 03 §3.5) Owner, admin and warden can hold, assign, cancel, check in and
  transfer in their scope; accountant and maintenance → `FORBIDDEN` on all five and see the board
  states without allocation controls; a resident → `FORBIDDEN` or `NOT_FOUND`; a warden scoped to
  P1 acting on a P2 bed, stay or resident → `NOT_FOUND`; `stay.backdate` only for owner and admin;
  a read-only organisation → `ORG_READ_ONLY` on all five and nothing changes.
- AC17: (isolation, audit) Every new action with another organisation's ids → `NOT_FOUND` and
  nothing changes; the stays table has RLS enabled and forced; each write writes exactly one
  complete audit row; the cross-tenant sweep lists every new action and audit case.
- AC18: (demo) After `pnpm db:seed-demo` the demo property has a live hold, expected arrivals and
  occupied beds (the board shows every state), and the demo resident's portal shows their bed;
  seeding twice changes nothing.

## Edge cases and failure modes
- **Double click:** hold returns the live hold; assign, check-in and transfer carry an
  idempotency key (ADR-008); cancel twice → `INVALID_TRANSITION` with nothing changed.
- **Race lost:** the exclusion constraint answers; the action maps it to `BED_UNAVAILABLE` /
  `RESIDENT_HAS_STAY` outside the failed transaction and the form keeps its input.
- **Expiry at the boundary:** expiry compares with the Clock's now (`hold_expires_at ≤ now` is
  expired); tests use the fake clock.
- **Time zones:** "today" is the property's calendar date (`propertyDate`), not UTC.
- **Bed condition changes during a stay:** maintenance or cleaning on an occupied bed is allowed
  (repairs happen in occupied rooms); the board keeps showing Occupied. Blocking isn't
  (`BED_OCCUPIED`).
- **Cross-property transfer:** allowed when the caller sees both properties; the resident's
  scope moves with them.
- **No-show:** the expected arrival is cancelled with the reason; the bed frees at once.
- **Another organisation's or property's ids:** `NOT_FOUND`, never `FORBIDDEN`.
- **Large property:** the board reads stays for all its beds in one query (no per-bed query).

## Non-functional
- **Speed:** each allocation write is one short transaction (bed row lock, insert, audit); p95
  under 300 ms server time. The board stays within its feature 2 budget (stays read in one
  query by bed ids).
- **Integrity:** invariant 1 lives in Postgres (exclusion constraints with `btree_gist`); money
  is integer paise; dates are calendar dates in the property's time zone.
- **Limits:** hold length from the property's `hold_hours` policy (0–720, default 48), a given
  `hours` 1–720. No new environment variable (see Interpretations).
- **Accessibility:** 320 px, keyboard, labelled fields, errors next to their field, the submit
  disabled while pending, and conflict messages that say what to do next (doc 03 §3.6).
- **Logs:** a refusal logs its error code with the stay and bed ids, never the resident's name or
  phone.

## Interpretations (open questions resolved here)
| Question | Decision | Based on |
|---|---|---|
| Where does the hold length come from? | The property's `hold_hours` policy (feature 2, default 48), overridable per hold (1–720 h). No `HOLD_HOURS` env variable: the per-property column already carries the default; doc 09 §9.5's row is updated to say so | doc 02 §2.8 ("48 h default, per property"), doc 01 §1.4 (confirmed thresholds), doc 03 `holdBed` `hours?` |
| How many holds may one resident have? | One live hold at a time (`RESIDENT_HAS_HOLD`, **[added]**); a resident with a stay may still hold a transfer target | PRD transfer journey ("reserve target"); doc 04 §4.2.4 constrains only stays per resident |
| When does a resident become `active`? | At check-in; a hold or expected arrival leaves them `prospect` | F6.2 "a reservation is not occupancy"; GLOSSARY Occupancy |
| What does "rules acknowledgement" record at check-in? | Staff confirm it (required); the onboarding acknowledgement is shown, not required | F6.1; residents spec F4.3 step 3 |
| What does "keys issued" record? | Yes or no on the stay | F6.1; doc 03 `checkIn` input |
| What is the "effective billing start"? | The arrival date, stored on the stay with the rate, deposit and cycle snapshot | doc 04 §4.5 Check-in ("billing starts at the check-in date"); GLOSSARY Check-in |
| Which dates may be in the past? | Hold and assign start today or later; check-in and transfer may be backdated only with `stay.backdate`; future check-in and transfer dates are refused | F6.2 "no backdating without permission"; doc 03 §3.5 `stay.backdate` |
| Can an expected arrival be transferred? | No: cancel and assign again (`INVALID_TRANSITION`) | doc 04 §4.5 Transfer ("must be active, checked in") |
| What happens to the old bed after a transfer? | Condition `cleaning` | doc 04 §4.5 Transfer; PRD transfer journey "inspect old bed" |
| Does check-in need verified documents? | No; the page warns | PRD admission journey lists review before assign but no hard rule; F4 verification is separate |
| Which property scopes a resident once allocated? | The bed's: hold, assign and transfer set `preferred_property_id` | residents spec, Decisions ("the property of their active stay takes precedence") |
| Deposit invoice and portal invite at check-in (doc 04 §4.5)? | Not in this feature: billing (5) creates deposit invoices from the stay; the invite stays manual until the outbox exists | doc 09 §9.1 (billing is feature 5); ADR-010 |
| Does the resident see a hold? | No, only an expected arrival or occupancy | F6.2; a hold is an internal reservation |

## Decisions
- No new ADR: the stays table and both exclusion constraints follow ADR-007 and doc 04 §4.2.4;
  idempotency keys follow ADR-008 (stored with a unique constraint); the permissions exist in
  doc 03 §3.5 and `PERMISSION_KIND` already classifies them as writes.
- `btree_gist` is created by the migration (a trusted extension in Postgres 16, so the
  migration role needs no superuser); the constraints and RLS live in a custom migration.
- `src/server/inventory/stays.ts` stays the one read of stays for inventory (board, refusals);
  the new `src/server/allocation` module owns every stay write.
