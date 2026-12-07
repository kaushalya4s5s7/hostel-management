---
type: ticket
id: landing-redesign-02
feature: landing-redesign
status: ready-for-agent
spec: docs/specs/landing-redesign.md
depends_on: [landing-redesign-01]
acs: [AC1, AC2, AC4]
---

# 02 Showcase tabs, how it works, promise, plans, FAQ, CTA, footer, motion

## Steps
- **Showcase:** tabs with the WAI-ARIA tabs pattern.
- **How it works:** three numbered steps.
- **Promise:** an accordion plus the mint card with chips and a big number.
- **Plans:** from PRD §12, labelled indicative.
- **FAQ:** an accordion.
- **Closing CTA and footer:** the warm footer with its columns.
- **Motion:** headline stagger on load; one reveal-on-scroll client component
  (IntersectionObserver adds a class after mount, so content stays visible without JS);
  everything off under `prefers-reduced-motion`.
- **Contrast:** a unit test of the landing palette, as in `tests/ui/design-tokens.test.ts`.
- **Docs:** update the ARCHITECTURE landing row and the README screenshot/description line.
- **Check:** `scripts/verify.sh --quick`.
