# Build Pipeline

How this project goes from the PRD to a deployed product. The process is
`docs/harness/METHODOLOGY.md`. A phase is done only when its gate passes.

```
Phase 0      Phase 1        Phase 2   Phase 3   Phase 4   Phase 5   Phase 6   Phase 7
Baseline ──► Refine design ─► Spec ──► Plan ───► Build ──► Verify ──► Learn ──► Ship
                               ▲                                        │
                               └──────── repeat 2–6 for each feature ───┘
```

## Current status

| Phase | Status |
|---|---|
| 0 Baseline | ✅ PRD (`0323fa7`) and untouched scaffold (`3952d67`) committed; TypeScript harness installed; `verify.sh` GREEN; lint hook, layer rules, docs check and test guard each proven to fire (retro R1–R3) |
| 1 Refine design | ✅ Docs 01–10 + GLOSSARY; grilling Q1–Q5 done; all 20 ADRs **Accepted**; human approved the design (2026-12-06) |
| 2 Spec | ✅ 21 specs approved (`docs/specs/`): the 19 product features of Phase 1, `landing-and-brand`, `release` |
| 3 Plan | ✅ 117 tickets in `docs/plans/<feature>/` (`python3 scripts/plan.py status`) |
| 4 Build | ✅ Every product ticket resolved; all of it on `main` |
| 5 Verify | ✅ `scripts/verify.sh` GREEN; 84 local end-to-end tests; `scripts/smoke.sh` GREEN on the live URL; CI on every push |
| 6 Learn | ✅ Mistakes and their permanent fixes in `docs/harness/retro-log.md` |
| 7 Ship | ✅ **Released as `v1.0.0`** (2026-12-08). Live on AWS Amplify (`ap-south-1`). The AWS operations resources of `release` tickets 02 and 03 are not created (no credits, the human's decision; TD172) |

**Next work starts at [`tech-debt.md`](tech-debt.md) "Pick up here".**

## Phase 1 open items to grill
- ~~ADR-002 Stage 0 database exposure~~ → public TLS endpoint, accepted (doc 10 §10.8.1).
- ~~ADR-004 password policy~~ → strict NIST, 15 chars single-factor / 8 with MFA, accepted.
- ~~ADR-005 RLS timing~~ → RLS on in Phase 1 (two layers), accepted.
- ~~ADR-009 payment back-ends~~ → simulated (default) + Razorpay test mode, accepted.
- ~~Scope interpretations in doc 01 §1.4~~ → accepted as written.
- ~~Thresholds in doc 02~~ → ₹25,000 (at or above, per-org), 48 h holds (per property), reminders −3d / due / +3d, accepted.

Grilling complete; design approved.

## Progress log
| Date | Entry |
|---|---|
| 2026-12-06 | Baseline and scaffold committed; harness methodology generalised; hosting decided (AWS Amplify, ADR-015); Phase 1 design docs drafted |
| 2026-12-06 | Grilling: Q1 ADR-002 public TLS RDS accepted; Q2 ADR-004 strict NIST password policy accepted; Q3 ADR-005 RLS in Phase 1 accepted; Q4 ADR-009 simulated + Razorpay test accepted; Q5 interpretations and thresholds confirmed |
| 2026-12-06 | Design approved; all ADRs Accepted. Phase 0: harness ported to TypeScript (hooks, verify, plan, check_docs, pre-commit, judges); verify GREEN; sensors proven |
| 2026-12-06 | `foundation` spec approved; 11 tickets planned; repository stays private for now (human) |
| 2026-12-08 | **Phase 1 complete:** all 19 product features on `main` (`81c3fe1`) and deployed; 113 of 117 tickets resolved; verify, 84 end-to-end tests and the live smoke check green. Left: `release` tickets 02, 03, 05, 06 (operations, human-gated AWS resources) |
| 2026-12-08 | **Phase 1 released (`v1.0.0`):** 115 of 117 tickets resolved, 2 not done by decision (AWS operations, TD172); live suite, security review and per-feature evaluation recorded in `docs/plans/release/progress.md` |
| 2026-12-08 | **Review round 1:** the reviewers' eleven points answered in the feature `review-round-1` (5 tickets): provider guard, GitHub Actions scheduler (ADR-030), forced demo reset after the live suite, deposit invoiced and paid on the settlement, complaint count, filter notices, policy pages, portal accessibility tests, README. Not built, with reasons in the README: private database endpoint, 7-day backups (refused by the free plan), malware scanning, WhatsApp and SMS |
| 2026-12-09 | **Review round 1, continued** (10 tickets in all): the live site on Razorpay test mode (ADR-031); the scheduler moved to EventBridge Scheduler and a Lambda because GitHub never started its schedule (ADR-032), with two alarms; the refund checked against payment records and approval closing the invoices it pays (ADR-033); port 5432 closed to the internet. Documented as not done because they cost money: the restore drill, 7-day backups, malware scanning |
