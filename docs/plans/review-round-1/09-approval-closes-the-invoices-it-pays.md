---
type: ticket
id: review-round-1-09
feature: review-round-1
status: resolved
spec: docs/specs/review-round-1.md
depends_on: [review-round-1-08]
acs: [AC15]
---

# 09 Approval closes the invoices it pays

## Steps
- The behaviour of the listed criteria in `docs/specs/review-round-1.md`, each with its test
  written first and tagged with its criterion.

## Notes
- Money: run in a session with the human, never headless. Migration `0084` is additive (a
  nullable column, a nullable `payment_id`, one check).
