---
type: spec
feature: properties-and-inventory
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/properties-and-inventory/
adrs: [ADR-002, ADR-005]
requirements: [F1.1, F1.2, F1.3, F1.4, F2.1, F2.2, F2.3, F2.4]
---

# Spec: Properties and inventory

## Problem and why now
An operator can sign in but has nothing to manage: no property, no rooms, no beds. Every later
feature (allocation, billing, checkout, maintenance, dashboard) hangs off a bed in a room in a
property. PRD FR-01 and FR-02: set up several properties with their structure and policies, and
know at any moment which beds exist, which are sellable and what state each is in. Fixed when an
owner can create two properties, fill them with rooms and beds, scope a warden to one of them,
and see totals that reconcile with the bed list.

## Scope
- **In:**
  - Properties: create, edit, settings and policies, archive.
  - Structure: blocks and floors.
  - Room types and rate cards.
  - Rooms with their beds; adding and archiving beds.
  - Bed conditions.
  - The occupancy board (labels and colour).
  - Physical vs sellable counts and portfolio totals.
  - Staff property scopes (`setMemberProperties`).
- **Out (explicitly):**
  - Stays, holds and allocation (feature 4). Until then no bed is occupied or reserved, but the
    board and every rule read stays through one function that feature 4 fills in.
  - Plan quotas (`PLAN_LIMIT_*`, feature 13).
  - Bulk import of beds (feature 12).
  - Photos and amenity icons.
  - Un-archiving a property.

## Behaviour (what, not how)
Each heading is a PRD capability; the tickets follow the same split.

**F1.1 / F1.2: properties, policies, scopes** (owner/admin: `property.manage`)
- **Properties section:**
  - A "Properties" section in the management shell lists the properties in the user's scope:
    name, code, mode, status, physical beds, sellable beds.
  - The portfolio totals above the list are the sums of those rows.
  - Empty state: "Add your first property".
- **Create a property:**
  - Name, a short code unique in the organisation (A–Z, 0–9, `-`, 2–12 characters, stored in
    upper case), address, timezone (default `Asia/Kolkata`) and mode (`pg` / `hostel` /
    `coliving`).
  - Policies, with these defaults:

    | Policy | Default |
    |---|---|
    | Notice days | 30 |
    | Billing day | 1 (1–28) |
    | Grace days | 5 |
    | Late fee | ₹0 |
    | Hold hours | 48 |
    | Checkout retention days | 90 |

    Money is entered in rupees and stored in paise.
  - A duplicate code → `CODE_TAKEN`.
- **Edit:** the same fields, from the property's Settings page.
- **Staff scopes:** on the Staff page, an owner/admin sets a staff member's scope: all
  properties, or a chosen list (`setMemberProperties`). Invitations already take the same
  choice (doc 03).
  - A staff member sees and acts only on properties in scope. A property outside it is
    `NOT_FOUND`, the same as another organisation's.

**F1.1: structure** (`inventory.manage`)
- **Blocks and floors:** a property has blocks (name) and floors (label, level). Both are
  optional: a small PG can have none.
- **Duplicates:** a duplicate name in the property → `NAME_TAKEN`.

**F1.3: archive** (`property.manage`)
- **Archiving:** archive a property with a reason. An archived property is read-only, is
  hidden from the list by default ("Show archived" reveals it), and keeps every row and its
  history.
- **When it's refused:** archiving is refused with `HAS_ACTIVE_STAYS` while any bed has an
  active or held stay. That is always false until feature 4.
- **No delete:** there is no delete action anywhere in this feature.

**F2.1: room types, rates, rooms, beds** (`inventory.manage`)
- **Room types:** name, capacity (1–20) and amenities (a short list of tags).
- **Rate cards:** monthly rent and deposit (paise, ≥ 0) effective from a date. A second card for
  the same date → `RATE_DATE_TAKEN`. The current rate is the latest card on or before today
  (property timezone).
- **Create room:** number (unique in the property → `ROOM_NUMBER_TAKEN`), type, optional
  block/floor, accessible flag, plus its beds in one step. Bed codes default to
  `<room>-A`, `<room>-B`, … up to the type's capacity, and can be edited. Bed codes are unique
  per property (`BED_CODE_TAKEN`, F2.3).
- **Add beds:** to an existing room. A room may exceed its type's capacity only with a
  confirmation, and the overflow is shown.
- **Archive bed:** with a reason (`BED_OCCUPIED` while it has a stay). Archived beds leave
  every count and the board but keep their rows.

**F2.2 / F2.3: bed states** (`inventory.condition`: owner, admin, warden, maintenance)
- **Conditions:** a bed's condition is `ready`, `cleaning`, `maintenance` or `blocked`, changed
  with a reason and audited.
- **Shown state:** `blocked` / `maintenance` / `cleaning` from the condition; `occupied` /
  `reserved` from stays (feature 4); otherwise `vacant`.
- **Blocking an occupied bed:** `BED_OCCUPIED`.
- **Allocatability:** one service function, `bedAllocatable(tx, bedId)`, answers whether a bed
  can be allocated. A bed can't be if it is blocked, under maintenance, being cleaned,
  archived, or its property is archived. Feature 4's hold and assign must call it, and its
  tests prove the refusal (F2 AC "blocked bed allocation rejected").

**F2.4 / F1 AC / F2 AC: occupancy board and counts** (every staff role in scope)
- **The board:** one property's beds grouped by block → floor → room. Each bed shows its code
  and state as **label + colour + icon** (the existing `BedStateBadge`), never colour alone.
- **Filters:** state, block and floor, kept in the URL.
- **Summary:**
  - physical beds (non-archived);
  - sellable beds (`ready`, non-archived, property active);
  - the count per state.
  The summary equals the bed list it summarises.
- **At 320 px:** a list grouped by room.

**Audit:** every create/update/archive/condition/scope change writes one audit row in the same
transaction (actions added to `AUDIT_ACTIONS`).

## Acceptance criteria
- AC1: (F1.1, F1.2) Given an owner, when they create a property with valid fields, then it
  appears in their list with the default policies; a second property with the same code (any
  case) → `CODE_TAKEN`; invalid policy values (billing day 29, negative fee) → `VALIDATION_FAILED`
  with field errors; editing persists and audits `property.updated`.
- AC2: (F1.2, F1.4) Given two properties P1 and P2 and a warden scoped to P1, when the warden
  lists properties, opens P2's board or changes a P2 bed's condition, then they see only P1 and
  P2 is `NOT_FOUND` (page 404); `setMemberProperties` needs `staff.manage`, refuses another
  organisation's property ids (`NOT_FOUND`) and audits `membership.scope_changed`.
- AC3: (F1 AC) The portfolio totals (physical, sellable) equal the sums of the per-property
  rows, and each row equals a direct count of that property's beds.
- AC4: (F1.1) Blocks and floors are created, renamed and listed per property; a duplicate
  name in the same property → `NAME_TAKEN`; the same name in another property is allowed.
- AC5: (F1.3) Archiving needs a reason, sets the property read-only (every inventory write
  on it → `INVALID_TRANSITION`), hides it from the default list, keeps all rows, and audits
  `property.archived`; no delete path exists for properties, rooms or beds.
- AC6: (F2.1) A room type with capacity 3 and a rate card; creating room 101 of that type
  creates beds `101-A`, `101-B`, `101-C`; a duplicate room number → `ROOM_NUMBER_TAKEN`; a bed
  code already used in the property → `BED_CODE_TAKEN` and nothing is created (one
  transaction); the current rate is the latest card on or before today in the property's
  timezone; a second card for the same date → `RATE_DATE_TAKEN`.
- AC7: (F2.1) Adding beds beyond the type's capacity is refused unless confirmed;
  archiving a bed with a reason removes it from counts and the board and audits `bed.archived`.
- AC8: (F2.2, F2.3) A warden or maintenance user in scope can set a bed's condition with a
  reason (audited `bed.condition_changed` with before/after); an accountant can't
  (`FORBIDDEN`); `bedAllocatable` is false for blocked, maintenance, cleaning and archived beds
  and for any bed of an archived property, true for a ready bed.
- AC9: (F2.4, F2 AC) The board shows every non-archived bed of the property with label +
  colour + icon; its summary (physical, sellable, per state) equals the counts of the beds it
  lists, under every filter combination tested.
- AC10: (isolation, N-series) Every action of this feature called with another
  organisation's ids → `NOT_FOUND` and nothing changes; RLS (`tenant_isolation`) is on every
  new table; the cross-tenant action list in `tests/db/isolation-and-audit.test.ts` includes
  the new actions.
- AC11: (audit) Every write in this feature writes exactly one complete audit row (the
  identity sweep's checks), with the reason where one is required.

## Edge cases and failure modes
- **Concurrency:** two admins create the same room number or bed code at once → one wins and
  the other gets the `*_TAKEN` code (the unique constraint decides, not a pre-check).
- **Retry:** a double submit creates one property/room (the form disables while pending; the
  unique keys make a retry fail safe).
- **Scope:** a staff member scoped to no properties sees an empty state, not an error. An
  owner/admin always has all properties.
- **Archived property:** reads still work for history; writes are refused.
- **Size:** a property with 1,000 beds renders the board in one query per section; the
  property list uses one aggregate query.

## Non-functional
- **Performance:** server work under 300 ms p95 for list/board reads at 1,000 beds (doc 10
  §10.1); the `beds(org_id, property_id, condition)` index from doc 04.
- **Limits:** room type capacity ≤ 20 and beds per room ≤ 20 come from the env module
  (`MAX_BEDS_PER_ROOM`).
- **Accessibility and layout:** 320 px, keyboard, labels on every field, state never by colour
  alone.
- **Logs:** inventory write errors log the error code without names or addresses.

## Decisions
- No new ADR: tables and constraints follow doc 04 §4.2.2, permissions doc 03 §3.5.
- **Rates** live on room types (rate cards), not on individual beds. A per-bed override is
  out of scope; feature 4's assign form takes the monthly rate, prefilled from the card.
- **Stays:** one read function, `staysByBed`, returns nothing until feature 4 adds the
  `stays` table. This keeps the board and the rules honest without a fake table.
