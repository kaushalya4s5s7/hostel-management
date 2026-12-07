---
type: ticket
id: release-06
feature: release
status: ready-for-agent
spec: docs/specs/release.md
depends_on: [release-05]
acs: [AC12, AC13]
---

# 06 Final reviews, go/no-go and the v1.0.0 tag

## Steps
- `evaluator` agent per built feature spec against the live URL; each externally checkable AC
  pass or explained.
- Security review of the codebase (tenant isolation, auth, uploads, secrets, headers) and of the
  AWS resources (least privilege, public exposure: RDS endpoint per TD1, bucket policy, roles).
- Accessibility pass per role (keyboard, 320 px, screen-reader names).
- `agent-skills:ship` go/no-go checklist.
- Every finding fixed with its test or registered in `docs/tech-debt.md` with a trigger; no
  blocker open; all recorded in progress.md with date, scope and verdict.
- `scripts/verify.sh` GREEN on `main`; the release commit's Amplify job succeeded; the
  coordinator tags `v1.0.0` with the human's go; tech-debt "Pick up here" and PIPELINE updated.

## Notes
- Reviews are read-only agents; fixes go through `/slice` tickets of the feature they belong to.
