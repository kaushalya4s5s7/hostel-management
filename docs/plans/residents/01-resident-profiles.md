---
type: ticket
id: residents-01
feature: residents
status: ready-for-agent
spec: docs/specs/residents.md
depends_on: []
acs: [AC1, AC2]
---

# 01 Resident profiles, list, detail and timeline (F4.1)

The tracer bullet: a warden creates a resident and finds them in the list with a timeline.

## Steps
- **Schema:** `residents` table (doc 04 §4.2.3, plus `preferred_property_id` with a composite
  foreign key to the property, `onboarding_status`, `verification_status`) with RLS. Columns
  are appended in the track's block in `schema.ts`; the RLS goes in a custom migration
  `residents_rls`.
- **Service** `src/server/residents/`:
  - `createResident` / `updateResident` (`resident.manage`, property scope through the
    preferred property, phone normalised to E.164, email lower case, only the ID's last 4
    kept);
  - `listResidents` (search, filters, paged);
  - `getResident` with a timeline (the audit rows for this entity, newest first).
- **Pages:** `/o/[orgSlug]/residents` (list, empty state), `/new`, and `/[residentId]` (detail
  and edit). Add the "Residents" nav section (`resident.view`).
- **Tests:** AC1 and AC2 (scope, maintenance 404/FORBIDDEN, accountant read-only).
