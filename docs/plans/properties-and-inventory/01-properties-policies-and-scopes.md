---
type: ticket
id: properties-and-inventory-01
feature: properties-and-inventory
status: ready-for-agent
spec: docs/specs/properties-and-inventory.md
depends_on: []
acs: [AC1, AC2, AC3]
---

# 01 Properties, policies and staff property scopes (F1.1, F1.2, F1.4)

The tracer bullet: an owner creates a property and sees it listed with its counts. A warden
scoped to another property can't see it.

## Steps
- **Schema:** `properties` table (doc 04 §4.2.2) with policy `CHECK`s,
  `UNIQUE(org_id, code)` and `tenant_isolation` RLS. Add a foreign key from
  `membership_properties.property_id` to it.
- **Service** `src/server/inventory/properties.ts`:
  - `createProperty` and `updateProperty` (`property.manage`, `CODE_TAKEN` from the unique
    constraint, rupees → paise, audit `property.created` / `property.updated`);
  - `listProperties(ctx)`: in scope, with physical and sellable counts in one aggregate query,
    plus the portfolio totals;
  - `setMemberProperties` (`staff.manage`, audit `membership.scope_changed`).
- **Pages:**
  - `/o/[orgSlug]/properties`: list, totals, empty state, "Show archived";
  - `/o/[orgSlug]/properties/new`;
  - `/o/[orgSlug]/properties/[propertyId]/settings`: edit.
  - Add the "Properties" nav section (`property.manage`, or any staff role for viewing; see
    Notes).
- **Staff page:** a scope control per staff member (all properties, or a checklist).
- **Tests** (Vitest, real Postgres): AC1, AC2 (warden scoped to P1 gets `NOT_FOUND` for P2) and
  AC3 (totals = sums = direct counts).

## Notes
- **Viewing vs managing:** properties are viewable by every staff role in scope, because the
  board needs them; create and edit need `property.manage`. Add a `property.view` permission
  only if doc 03 §3.5 needs a row; keep the matrix test in sync.
- **Counts:** they read beds (ticket 03). Until then they are 0, and the query is written
  against the `beds` table once 03 lands. Write `countBeds` so 03 can fill it in. If that is
  awkward, create an empty `beds` table here.
- **Records:** add the new actions to `AUDIT_ACTIONS` and to the isolation sweep list.
