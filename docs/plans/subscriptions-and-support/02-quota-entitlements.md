---
type: ticket
id: subscriptions-and-support-02
feature: subscriptions-and-support
status: ready-for-agent
spec: docs/specs/subscriptions-and-support.md
depends_on: [subscriptions-and-support-01]
acs: [AC3]
---

# 02 Atomic quota checks on properties and beds (F17.1)

## Steps
- **`assertQuota(tx, orgId, { properties?: n, beds?: n })`:** locks the organisation's
  subscription row (`FOR UPDATE`), counts usage inside the transaction, and throws
  `PLAN_LIMIT_PROPERTIES` / `PLAN_LIMIT_BEDS` (new error codes, 403).
- **Call it** in `createProperty`, `createRoom` and `addBeds` (`src/server/inventory/*`; the
  only inventory edits allowed for this track), before inserting.
- **UI:** the form errors explain the limit and link to the Plan page.
- **Tests:** AC3, including 4 concurrent `addBeds` at the edge on an 8-connection pool, and
  archived rows not counting.
