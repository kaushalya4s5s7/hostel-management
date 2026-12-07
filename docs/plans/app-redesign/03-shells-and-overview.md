---
type: ticket
id: app-redesign-03
feature: app-redesign
status: ready-for-agent
spec: docs/specs/app-redesign.md
depends_on: [app-redesign-02]
acs: [AC4, AC5, AC7]
---

# 03 Shells, banners and the Overview dashboard

## Steps
- **Management frame:** the spec's sidebar (wordmark, organisation block with role line or
  `RoleSwitcher`, nav rows with a mint pill for `aria-current`, theme switch and user menu at
  the bottom on desktop), slim top bar (mobile menu button; user menu on mobile). Keep the
  disclosure behaviour, ids and aria attributes exactly. Do not edit `nav-items.ts`.
- **Banners:** demo, subscription and support banners as slim rounded strips (`rounded-2xl`,
  tinted surface, icon, one sentence, link) rendered inside the content column with spacing;
  roles (`note` / `status`) and copy unchanged.
- **Building blocks (`src/components/layout/`):** `PageHeader` (title, subtitle, actions),
  `StatTile` (label, value in Bricolage, optional hint), `EmptyState` (icon, heading, text,
  action), `WelcomeBanner` (greeting, org name, action, animated bed grid), and a
  `tableClasses` helper (panel wrapper, header row, body rows).
- **Overview (`src/app/o/[orgSlug]/page.tsx`):** welcome banner (greeting by the hour in
  `DEFAULT_TIME_ZONE`, first name from the user if available in ctx/getPageUser, else no name),
  stat tiles (properties, physical beds, sellable beds), properties list panel, next-steps
  checklist. Same data calls as today; action "Add a property" only with `property.manage`.
- **Portal and platform shells:** per the spec.
- **Check:** `scripts/verify.sh --quick`; tests touching the shell (`grep -rl
  management-frame tests src e2e`) still pass unchanged.
