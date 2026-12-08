---
type: ticket
id: review-round-1-11
feature: review-round-1
status: resolved
spec: docs/specs/review-round-1.md
depends_on: [review-round-1-09]
acs: [AC17]
---

# 11 No deposit invoice at exit

## Steps
- The behaviour of the listed criteria in `docs/specs/review-round-1.md`, each with its test
  written first and tagged with its criterion.

## Notes
- Money: not run headless. `billChunk` takes `withoutDeposits`; only `finalizeEndedStay` sets it.
