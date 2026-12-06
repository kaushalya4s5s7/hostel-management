# Build Pipeline

How this project goes from the PRD to a deployed product. The process is
`docs/harness/METHODOLOGY.md`; the design method is `docs/harness/SYSTEM-DESIGN.md`. A phase is
done only when its gate passes.

```
Phase 0      Phase 1        Phase 2   Phase 3   Phase 4   Phase 5   Phase 6   Phase 7
Baseline ──► Refine design ─► Spec ──► Plan ───► Build ──► Verify ──► Learn ──► Ship
                               ▲                                        │
                               └──────── repeat 2–6 for each feature ───┘
```

## Current status

| Phase | Status |
|---|---|
| 0 Baseline | 🟡 PRD committed (`0323fa7`); untouched Next.js 16.5 scaffold committed (`3952d67`). Next: TypeScript harness, `verify.sh` GREEN, lint hook proven |
| 1 Refine design | 🟡 Docs 01–10 + GLOSSARY drafted; doc 07 research (67 refs) folded into ADR-004, -005, -006, -007, -010, -011, -020; ADR-002, -004, -005, -009, -015 **Accepted**; the rest Proposed. Grilling done (Q1–Q5). Next: human approval |
| 2–7 | not started |

## Phase 1 open items to grill
- ~~ADR-002 Stage 0 database exposure~~ → public TLS endpoint, accepted (doc 10 §10.8.1).
- ~~ADR-004 password policy~~ → strict NIST, 15 chars single-factor / 8 with MFA, accepted.
- ~~ADR-005 RLS timing~~ → RLS on in Phase 1 (two layers), accepted.
- ~~ADR-009 payment back-ends~~ → simulated (default) + Razorpay test mode, accepted.
- ~~Scope interpretations in doc 01 §1.4~~ → accepted as written.
- ~~Thresholds in doc 02~~ → ₹25,000 (at or above, per-org), 48 h holds (per property), reminders −3d / due / +3d, accepted.

Grilling complete. Remaining: the human approves the design (all other ADRs → Accepted).

## Progress log
| Date | Entry |
|---|---|
| 2026-12-06 | Baseline and scaffold committed; harness methodology generalised; hosting decided (AWS Amplify, ADR-015); Phase 1 design docs drafted |
| 2026-12-06 | Grilling: Q1 ADR-002 public TLS RDS accepted; Q2 ADR-004 strict NIST password policy accepted; Q3 ADR-005 RLS in Phase 1 accepted; Q4 ADR-009 simulated + Razorpay test accepted; Q5 interpretations and thresholds confirmed |
