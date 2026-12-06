---
type: ticket
id: identity-and-access-05
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-04]
acs: [AC16]
---

# 05 Management sidebar and resident portal shell

## Steps
- `/o/[orgSlug]/layout.tsx`: sidebar with sections filtered by the active role (Overview,
  Staff, Activity, Account security; nothing disabled), collapses to a menu button < 768 px;
  header with org name, role switcher (when several roles), user menu with sign-out.
- Overview placeholder with next steps. `/portal` layout: mobile bottom navigation, Home
  ("Your hostel will appear here") and Profile/security.
- Resident visiting `/o/<slug>` → 404 (AC16). Playwright per role.

## Notes
- Server components; client components only for the menu toggle and switcher.
