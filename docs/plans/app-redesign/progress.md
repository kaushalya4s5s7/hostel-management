# Progress: app-redesign

Handoff log, newest last.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec written and approved by the coordinator under the standing rules after the human chose the fonts (Bricolage Grotesque + Instrument Sans), landing unification and merge to `integration` only; one Sonnet builder in `wt/design`, branched from `integration` at f846bad |
| 2026-12-07 | 01 | Bricolage Grotesque + Instrument Sans in the root layout (IBM Plex and landing fonts removed), palette and radius tokens re-tuned, ui primitives restyled (pill buttons, 12px inputs, 20px panels, one float shadow), landing serif/all-caps removed; tests/ui/type-system.test.ts added, token pairs added |
| 2026-12-07 | 02 | BedGrid (SVG pattern plus deterministic tinted cells, staggered fade via nth-child CSS) and Wordmark in components/brand; auth layout two-column with photo panel at lg (account security pages opt out through AuthPlain and the has() selector); AuthHeading on every auth page; alerts and notices as tinted strips; demo sign-in as role tiles (aria-label kept); /orgs as panels with initial avatars. e2e strings unchanged (headings, labels, Try the demo as X, (this device)) |
| 2026-12-07 | 03 | Management frame: sticky 17rem sidebar from md (wordmark, org block with role line or RoleSwitcher, 40px pill nav, theme switch and user menu at the foot); the sidebar head and the mobile top bar are one <header> so the banner landmark still holds orgName and 'Role: X' (e2e unchanged); two UserMenu instances (bar variant on mobile, sidebar variant from md; only one is displayed). Banners are rounded strips inside the content column. components/layout: PageHeader, StatTile, EmptyState, tableClasses, WelcomeBanner. Overview rebuilt (welcome banner, 3 tiles, properties list, next steps; h1 Overview is sr-only). Portal header and tabs, platform header with PlatformNav
