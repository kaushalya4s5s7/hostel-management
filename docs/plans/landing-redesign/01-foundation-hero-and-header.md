---
type: ticket
id: landing-redesign-01
feature: landing-redesign
status: ready-for-agent
spec: docs/specs/landing-redesign.md
depends_on: []
acs: [AC1, AC3, AC5, AC6]
---

# 01 Landing type, palette, images, header and hero

## Steps
- **Fonts and palette:** Instrument Sans and Instrument Serif through `next/font/google` in a
  landing module; landing-scoped CSS variables (the palette from the spec, light and dark) on
  a `.landing` wrapper.
- **Images:** 3–5 Unsplash-License photos of Indian hostel/PG/co-living life, downloaded to
  `public/landing/` (resized to at most 2400 px wide), with credits in
  `docs/design/landing-credits.md`.
- **Header:** sticky, a hairline border, anchors, Sign in, a pill Get started, a mobile
  disclosure menu.
- **Hero:** a label, a two-line headline with one italic-serif phrase, the rounded image panel
  with overlay copy and a call to action. The LCP image has `priority`.
- **Remove** the old placeholder sections that the new design replaces. Keep or reuse
  `bed-board-example.tsx` for the showcase.
- **Check:** `scripts/verify.sh --quick`. Make sure the CSP stays clean (no inline style
  attributes).
