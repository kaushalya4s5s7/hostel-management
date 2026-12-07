# Progress: landing-redesign

Handoff log, newest last.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec drafted from the human's reference screenshots (`design-reference/`, git-ignored); track L of docs/plans/PARALLEL.md; awaiting human approval |
| 2026-12-07 | — | Spec approved by the human (wave 3, parallel); built by one Sonnet builder per docs/plans/PARALLEL.md |
| 2026-12-07 | landing-redesign-01 | Instrument Sans/Serif (next/font), scoped `.landing` palette, 4 Unsplash photos in `public/landing/` (credits in docs/design/landing-credits.md), sticky header with mobile menu, hero with LCP image; the old placeholder sections are replaced (the bed board moves into the showcase in 02) |
| 2026-12-07 | landing-redesign-02 | Showcase tabs (WAI-ARIA), how it works, promise accordion + mint card, plans (PRD §12, indicative), FAQ, closing CTA, warm footer (the theme switch moves there), reveal-on-scroll and headline stagger (off under reduced motion); `tests/ui/landing-palette.test.ts`; e2e/landing.spec.ts keyboard tests now focus the footer theme switch directly instead of tabbing to it (assertions unchanged); TD50-TD53 |
