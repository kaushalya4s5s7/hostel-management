---
type: ticket
id: release-03
feature: release
status: wontfix
spec: docs/specs/release.md
depends_on: [release-02]
acs: [AC1, AC3, AC4]
---


> **Not done in Phase 1 (2026-12-08, the human's decision):** the AWS account has no credits and
> must not be charged, so these resources are not created. Registered in `docs/tech-debt.md`
> (TD172) with its trigger; the ticket text below stays as the plan for when credits exist.
# 03 Edge firewall and external uptime check (AWS, us-east-1)

**Human gate** as in ticket 02: shape, `cdk diff`, monthly cost (the WAF web ACL, its rules,
requests, and any Amplify firewall charge) approved before deploy and recorded in progress.md.

## Steps
- Stack `HostelEdge` (us-east-1): R7 web ACL `hostel-edge` with its five rules in order (the
  common rule set in count mode), R10 health check `hostel-ready`, `hostel-alerts-edge` (R8) and
  the `hostel-uptime` alarm; `cdk bootstrap` us-east-1; synth assertions test.
- Associate the web ACL with the Amplify app (Amplify firewall), as the Amplify docs describe.
- After 7 days, review the common rule set's sampled requests, record it, and switch it to block
  (a second, approved `cdk diff`).
- **Verify live:** AC3 (rules and actions; the sign-in rate rule answers 403 under load from one
  address while `/` serves others), AC4 (all alarms, confirmed subscriptions, the uptime alarm
  proved with `set-alarm-state` then reset, a request id found in the SSR log group).

## Notes
- Close TD6 in tech-debt.md (managed rule groups now on); note the count-to-block date.
- The load test for AC3 targets only `/sign-in` with no credentials and stays under a few
  hundred requests.
