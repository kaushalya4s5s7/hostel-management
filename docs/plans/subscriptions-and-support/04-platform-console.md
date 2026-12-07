---
type: ticket
id: subscriptions-and-support-04
feature: subscriptions-and-support
status: ready-for-agent
spec: docs/specs/subscriptions-and-support.md
depends_on: [subscriptions-and-support-02, subscriptions-and-support-03]
acs: [AC4]
---

# 04 Platform console: plans, trials, renewal, status (F17.1)

## Steps
- **`getPlatformCtx()`:** a session user with a platform role, otherwise `notFound()`.
- **`/platform`:** an organisation list with plan, effective status, usage and dates;
  search; paged.
- **Actions** (`platform.manage`):
  - `changePlan` (`PLAN_BELOW_USAGE`);
  - `extendTrial` (≤ 30 days);
  - `recordRenewal(periodEnd)`;
  - `setSubscriptionStatus` (with a reason).
  Each is audited in the target organisation's audit log under that organisation's tenant
  (`withTenant` on the target org id).
- **Tests:** AC4. An org owner calling these gets `FORBIDDEN`; the audit row lands in the
  target organisation.
