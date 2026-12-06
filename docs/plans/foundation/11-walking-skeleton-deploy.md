---
type: ticket
id: foundation-11
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-10]
acs: [AC18]
---

# 11 Walking skeleton on Amplify with RDS

## Steps
- RDS PostgreSQL 16 (`ap-south-1`, single-AZ, TLS required, public endpoint per ADR-002/TD1),
  credentials in Secrets Manager; Amplify app on `main` with the compute IAM role (ADR-015).
- `amplify.yml`: install, bootstrap/migrate as `migrator`, build; `DATABASE_URL` with
  `sslmode=verify-full` and the RDS CA bundle.
- `scripts/smoke.sh <url>`: health 200, ready 200, request id and security headers, landing
  page (AC18).

## Notes
- Needs the human: a fresh `aws login` and the Amplify GitHub connection (console action).
