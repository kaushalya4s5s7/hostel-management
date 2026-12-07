---
type: ticket
id: release-04
feature: release
status: ready-for-agent
spec: docs/specs/release.md
depends_on: [release-01]
acs: [AC9, AC10]
---

# 04 README an evaluator can follow, its test, and the extended smoke script

## Steps
- **Test first** `tests/harness/readme.test.ts` (AC9): configuration table = `env.ts` schema keys
  (both ways, default and meaning present), live link = `BETTER_AUTH_URL` in `amplify.yml`, every
  org role in "Try the demo", one "Features" bullet per approved spec with a resolved plan, every
  command in "How to test"/"Run locally" exists, "Deploy" names R1–R11 and the Stage 0 resources,
  the old "added as features land" note gone.
- **README** rewritten in the spec's order (what it is + live link, Try the demo, Features with
  limits and tech-debt ids, How to test (local, live, a 10-minute tour per role), Run locally,
  Architecture, How this was built, Deploy (all resources, rotation, restore), Configuration,
  Backups and recovery, Data export and account closure, Security).
- **Smoke** (AC10): extend `scripts/smoke.sh` with the jobs and reset route refusals, the demo
  buttons, `/api/ready` storage, the signed-out redirect; the existing harness test of the
  script (if any) updated; run it against the live URL and paste the result into progress.md.
- **Docs:** doc 01 A170–A171; doc 03 the reset route; ARCHITECTURE rows (`src/server/demo/`,
  `infra/`); doc 10 §10.3/§10.8.2 "as built"; GLOSSARY (Retired demo organisation);
  tech-debt TD170, TD171, TD18 narrowed; PIPELINE status.

## Notes
- The README must not contain an email address, account id beyond what is already public in it,
  or any secret value.
- Features 6, 7, 9, 10 and 12 add their own README bullets; this ticket only checks they exist
  and fills the structure around them.
