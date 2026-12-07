---
type: ticket
id: brand-jostel-01
feature: brand-jostel
status: resolved
spec: docs/specs/brand-jostel.md
depends_on: []
acs: [AC1, AC2, AC3, AC4]
---

# 01 Name, mark, icons, display font and brass token

## Steps
- Rename user-facing strings; update tests and e2e expectations.
- New `WordmarkMark`, `Wordmark` in Instrument Serif, `src/app/icon.svg`, `apple-icon.tsx`.
- Load Instrument Serif in the root layout; `font-display`; `--brass`, `--ld-brass`.
- Tests: `tests/ui/brand.test.ts`; adjust `tests/ui/type-system.test.ts` (display face allowed).
