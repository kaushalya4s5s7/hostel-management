---
type: ticket
id: allocation-and-check-in-05
feature: allocation-and-check-in
status: ready-for-agent
spec: docs/specs/allocation-and-check-in.md
depends_on: [allocation-and-check-in-04]
acs: [AC14, AC15]
---

# 05 Stay history and the resident's own bed (F6.3, FR-15)

## Steps
- **`listStays`** (`resident.view`, staff in scope): every hold and stay of a resident, newest
  first, with property, room, bed, kind, status, dates, rate, deposit, cycle, check-in details,
  reasons and the transfer link. A hold past its expiry reads as expired even before a write
  marks it.
- **`ownStay`** (`resident.view` ◐): the resident's own expected arrival or occupancy, never a
  hold; another resident's stay id → `NOT_FOUND`.
- **Resident detail page:** a "Stays" history under the Bed panel; actions only for
  `allocation.manage` (an accountant sees history only).
- **Portal home** (`src/app/portal/page.tsx`): "Your bed" card (property, room, bed, from / since,
  monthly rate in rupees, cycle) replaces the placeholder once there is an expected arrival or a
  stay.
- **Tests:** `tests/db/allocation-history.test.ts`: AC14 (ordering, transfer chain, accountant
  read, scope moving with the bed: warden of the new property sees, warden of the old one gets
  `NOT_FOUND`) and AC15 (own stay shown, hold hidden, another resident's → `NOT_FOUND`).

## Notes
- Shared files touched: `src/app/portal/page.tsx`, the resident detail page. No new server
  action (reads only), so no sweep entry; the resident-role visibility goes through
  `authorize()`'s ownership (`residentUserId`).
- Not touched: `nav-items.ts` (no new section; the portal keeps Home and Profile).
