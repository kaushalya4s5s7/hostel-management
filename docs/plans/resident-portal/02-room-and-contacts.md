---
type: ticket
id: resident-portal-02
feature: resident-portal
status: ready-for-agent
spec: docs/specs/resident-portal.md
depends_on: [resident-portal-01]
acs: [AC6, AC7]
---

# 02 My room and Contact the office (F15.1 room details, support contacts)

The resident sees their room and stay terms, and the office's contacts that staff set in
property settings.

## Steps
- **Migration:** `pnpm db:generate --name property_contacts`: nullable `office_phone`,
  `emergency_phone` (CHECK E.164 as residents), `office_email`, `office_hours`
  (CHECK length ≤ 120) on `properties`. No RLS change (the table's policies cover new columns).
- **Staff:** `updateProperty` (`src/server/inventory/properties.ts`) accepts the four fields
  (Zod, phone normalised like residents); `property-form.tsx` gains an "Office contacts"
  group on the settings page; audit `property.updated` with before/after.
- **Reads** (`src/server/residents/portal.ts` or `src/server/allocation/portal.ts`, through
  `withTenant` and `authorize(resident.view)` ◐ own):
  - `ownRoom(ctx)`: current or expected stay with property, address, block, floor, room,
    room type, capacity, amenities, bed, snapshot terms, the property's `notice_days`; for
    `former` the last stay; selects no other resident's columns;
  - `ownStayHistory(ctx)`: own stays (kind `stay`, not cancelled), newest first;
  - `ownPropertyContacts(ctx)`: the resident's property (active stay → preferred → last
    stay) and its contact fields.
- **Pages:** `/portal/room` and `/portal/contacts` (+ `loading.tsx`), design-system
  components, empty states as the spec; `tel:` / `mailto:` links; the access-ended page
  (ticket 01) now shows the contacts.
- **Tests:** `tests/db/portal-room.test.ts` (AC6: fields, expected arrival, transfer history,
  a shared room whose rendered output has no other resident's name or phone: render the page
  component or assert the service's returned keys), `tests/db/portal-contacts.test.ts` (AC7:
  save + audit, validation per field, warden `FORBIDDEN`, the three empty states, active stay
  over preferred property).

## Notes
- **Shared files:** `src/server/db/schema.ts` (append columns to `properties`), `drizzle/`,
  `src/server/inventory/properties.ts`, `src/components/inventory/property-form.tsx`, the
  properties tests that snapshot the property shape (extend, never loosen).
- No new permission, no env key.
