---
type: ticket
id: app-redesign-04
feature: app-redesign
status: ready-for-agent
spec: docs/specs/app-redesign.md
depends_on: [app-redesign-03]
acs: [AC6, AC7]
---

# 04 List pages on the building blocks, docs

## Steps
- **Pages:** move these onto `PageHeader` / `StatTile` / `EmptyState` / `tableClasses`, without
  changing data, permissions or copy beyond layout: `o/[orgSlug]/properties/page.tsx` (and its
  `new` / property header if they only need class changes), `residents/page.tsx` (list only,
  not `[residentId]`), `staff/**`, `activity/page.tsx`, `plan/page.tsx`, `support/**`,
  `platform/**`, `portal/page.tsx`, `portal/profile`. Shared form kits
  (`components/inventory/form-kit.tsx`, `components/auth/text-field.tsx`) get the new field
  look. Never touch the wave-4 files listed in the spec's Out.
- **Docs:** `ARCHITECTURE.md` (the `components/layout` and `components/brand` folders), doc 05
  §5.12 a short note on the type system and tokens, ADR-013 consequence line ("Type: Bricolage
  Grotesque + Instrument Sans, 2026-12-07"), the landing spec's Decisions get a line that
  app-redesign superseded its fonts. Remove stale mentions of IBM Plex.
- **Check:** `scripts/verify.sh --quick`; record any e2e text you had to keep as-is.
