---
type: ticket
id: release-02
feature: release
status: wontfix
spec: docs/specs/release.md
depends_on: [release-01]
acs: [AC1, AC2, AC5, AC6]
---


> **Not done in Phase 1 (2026-12-08, the human's decision):** the AWS account has no credits and
> must not be charged, so these resources are not created. Registered in `docs/tech-debt.md`
> (TD172) with its trigger; the ticket text below stays as the plan for when credits exist.
# 02 Jobs every 5 minutes, alarms, budget, backups and SES (AWS, ap-south-1)

**Human gate:** every resource and change is shown to the human (shape, `cdk diff` or exact CLI
command, monthly cost) and created only after their approval, recorded in progress.md (AC1).
Never autonomous (`scripts/loop.sh` is not used for this ticket).

## Steps
- **CDK app** `infra/` (own `package.json` and lockfile; `aws-cdk-lib`, `constructs`, `aws-cdk`
  pinned exact; explain the install first; excluded from the app's tsconfig, ESLint,
  dependency-cruiser and Amplify build). Stack `HostelOps` (ap-south-1): R1 (bundling the
  ticket-01 handler), R2, R3, R4, R5, R6, `hostel-alerts` (R8), the R9 alarms except the uptime
  alarm, the RDS auth-failure metric filter, R11. `cdk synth` output checked by a unit test
  (resource counts and key properties with `aws-cdk-lib/assertions`).
- `cdk bootstrap` (ap-south-1), `cdk diff` → human → `cdk deploy`.
- **Changes** C1 (backup retention 7, Performance Insights), C2 (abort-multipart lifecycle), C3
  (SES production access check; `MAIL_MAX_PER_SECOND` ≤ `MaxSendRate` in the Amplify
  environment and `amplify.yml`), C4 (SSR logs to `/aws/amplify/d1szi60yyemdty`, from the
  Amplify docs), C5: each as an exact CLI command written into README "Deploy" first.
- **Restore drill** (AC5): restore to a point in time as `hostel-db-restore-drill`, verify over
  TLS (counts), delete; times in progress.md.
- **Verify live:** AC2 (schedule, Lambda config, invocations and 200s over an hour, a due job run
  without a page open), AC5, AC6 with read-only AWS calls; paste the outputs (no secrets) into
  progress.md.

## Notes
- If the account plan refuses a change (TD19 history), stop and ask the human; never work around.
- The subscription email address comes from the human; it is not written into the repository
  (pass it as a CDK context value at deploy).
- Close KD80, TD15, TD17, TD19 (or re-date it), TD100's bucket part in tech-debt.md.
