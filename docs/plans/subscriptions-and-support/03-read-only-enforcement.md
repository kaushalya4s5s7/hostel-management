---
type: ticket
id: subscriptions-and-support-03
feature: subscriptions-and-support
status: ready-for-agent
spec: docs/specs/subscriptions-and-support.md
depends_on: [subscriptions-and-support-01]
acs: [AC5]
---

# 03 Grace banner and read-only enforcement in authorize() (F17.3)

## Steps
- **`permissions.ts`:** `PERMISSION_KIND: Record<Permission, "read" | "write">` covers every
  permission. A test fails if one is missing.
- **ctx:** `resolveCtx` reads the subscription in the existing membership query (getCtx stays
  at ≤ 2 queries) and puts `subscriptionStatus` on the ctx.
- **`authorize()`:** a write permission while `read_only` or `closed` throws
  `ORG_READ_ONLY` (new code, 403). Resident portal contexts follow the same rule: reads only.
- **Banner** in the management shell for trialing (days left), grace (date) and read_only
  (what still works), with `role="status"`.
- **Tests:** AC5: every write action of the merged code base on a read-only organisation is
  refused with no row changed; reads succeed.
