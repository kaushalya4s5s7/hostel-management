---
type: ticket
id: app-redesign-01
feature: app-redesign
status: ready-for-agent
spec: docs/specs/app-redesign.md
depends_on: []
acs: [AC1, AC2, AC7]
---

# 01 Type system, tokens, UI primitives and the landing's fonts

## Steps
- **Fonts:** in `src/app/layout.tsx` load Instrument Sans (variable) as `--font-sans-src` and
  Bricolage Grotesque (variable, `axes: ["opsz"]` if supported) as `--font-heading-src`
  through `next/font/google`, `display: "swap"`; remove IBM Plex. In `globals.css`
  `--font-sans` / `--font-heading` point at them. Headings get tracking and optical size via a
  `@layer base` rule on `h1–h3` and `.font-heading`.
- **Tokens:** replace the `:root` and `.dark` values with the spec's table (add `--sidebar`,
  `--color-sidebar`); keep the bed/status tokens; radius base `0.75rem` with the hierarchy
  (`--radius-panel: 1.25rem`, `--radius-banner: 1.75rem` exposed as `rounded-panel` /
  `rounded-banner` through `@theme`).
- **Primitives (`src/components/ui/**`):** button pill-shaped, sizes unchanged in height,
  primary teal; outline uses `--border` on `--card`; input 12 px radius, `bg-card`, softer focus
  ring; card 20 px radius, hairline border, no shadow; badge pill; dialog/toast one soft shadow
  and 20 px radius; label 13 px medium.
- **Landing:** delete `src/components/landing/fonts.ts`; `.landing` uses the root font vars;
  remove `.ld-serif` and its spans (plain text; the big serif numbers become Bricolage 600 in
  the accent colour); turn all-caps section labels into sentence-case muted labels, or drop
  them where they repeat the heading.
- **Tests:** add `tests/ui/type-system.test.ts`: no `IBM_Plex`, `Instrument_Serif`,
  `font-style: italic` or `ld-serif` in `src/` (AC1). Add the new contrast pairs to
  `tests/ui/design-tokens.test.ts` (AC2); do not loosen any existing pair.
- **Check:** `scripts/verify.sh --quick` and the two `tests/ui` files.
