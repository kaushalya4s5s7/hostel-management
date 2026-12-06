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
| 1 Refine design | 🟡 Docs 01–10 + GLOSSARY drafted; doc 07 research (67 refs) folded into ADR-004, -005, -006, -007, -010, -011, -020; all ADRs **Proposed** except ADR-015 (Accepted). Next: grilling → ADRs Accepted, human approval |
| 2–7 | not started |

## Phase 1 open items to grill
- ADR-002 Stage 0 database exposure (public TLS endpoint vs private + NAT).
- ADR-005 RLS now vs as the first hardening step.
- ADR-009 Razorpay test mode vs simulated-only.
- Scope interpretations in doc 01 §1.4 (semester, late fee, proration, OTP, WhatsApp).
- Thresholds in doc 02 (₹25,000 approval threshold, 48 h holds, reminder schedule).

## Progress log
| Date | Entry |
|---|---|
| 2026-12-06 | Baseline and scaffold committed; harness methodology generalised; hosting decided (AWS Amplify, ADR-015); Phase 1 design docs drafted |
