---
type: ticket
id: foundation-09
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-08]
acs: [AC16, AC3, AC5, AC15]
---

# 09 Design tokens, primitives, landing page and the Playwright suite

## Steps
- Tailwind 4 tokens (colour, spacing, radius, type) for light and dark in `globals.css`;
  shadcn/ui primitives in `src/components/ui/` (button, input, label, card, badge, skeleton,
  toast).
- Root layout: `lang="en-IN"`, skip link, theme switch (persists across reloads); public landing
  page replacing the starter.
- Playwright (`e2e/`): axe scan (no serious/critical) light + dark at 320 and 1280 px, keyboard
  path, theme persistence (AC16); HTTP checks for health, request id and headers on a page, a
  route and a 404 (AC3, AC5, AC15).
