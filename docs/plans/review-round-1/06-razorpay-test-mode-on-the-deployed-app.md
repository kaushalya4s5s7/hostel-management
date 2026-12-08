---
type: ticket
id: review-round-1-06
feature: review-round-1
status: resolved
spec: docs/specs/review-round-1.md
depends_on: [review-round-1-01]
acs: [AC12]
---

# 06 Razorpay test mode on the deployed app

## Steps
- The behaviour of the listed criteria in `docs/specs/review-round-1.md`, each with its test
  written first and tagged with its criterion.

## Notes
- Money and configuration: run in a session with the human, never headless.
- The keys are typed by the human into `scripts/set-razorpay-keys.sh`; they never pass through
  an agent.
