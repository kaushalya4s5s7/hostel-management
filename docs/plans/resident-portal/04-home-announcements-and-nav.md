---
type: ticket
id: resident-portal-04
feature: resident-portal
status: ready-for-agent
spec: docs/specs/resident-portal.md
depends_on: [resident-portal-02, resident-portal-03]
acs: [AC12, AC13, AC14]
---

# 04 Home, announcements and the portal navigation (F15.1 home, notices)

Home becomes the resident's summary; announcements get their own inbox filter; the bottom
navigation is reorganised.

## Steps
- **Home data** (`src/server/residents/portal-home.ts`, one `withTenant`): own resident and
  stay (existing `ownStay`), open complaints count + newest (`ticket.view` ◐), latest three
  announcement notifications, the phase from the ctx. Bounded queries; no N+1.
- **Home page** (`src/app/portal/page.tsx`): registration prompt, bed card (→ My room; former
  sentence), complaints card, announcements, quick links (My room, Documents, Contact the
  office), empty state. The dues card is ticket 05's: leave a slot.
- **Inbox filter:** `listInbox` (`src/server/communications/inbox.ts`) gains
  `filter: "announcements"` (kinds `announcement`, `announcement_urgent`), combinable with
  unread only; the filter control on `/portal/inbox` and `/o/[orgSlug]/inbox`.
- **Nav:** `NavItem` gains optional `also?: string[]` prefixes for `isCurrent`;
  `PORTAL_NAV` = Home, Payments (`/portal/payments`, also `/portal/invoices`,
  `/portal/receipts`), Complaints, Inbox, Profile. Until ticket 05, `/portal/payments` is a
  page that shows the open invoices from billing's `listOwnInvoices` (amount due > 0) and
  "All invoices"; ticket 05 adds dues, paying and receipts. Profile lists My room, Documents,
  Contact the office.
- **Tests:** `tests/db/portal-home.test.ts` (AC12 for each fixture state, through the home
  service and a render of the page's sections), `tests/db/communications-inbox.test.ts`
  extended (AC13: append cases, never loosen), `src/components/shell/nav-items.test.ts` (AC14,
  `isCurrent` with `also`).

## Notes
- **Shared files:** `src/components/shell/nav-items.ts` (`NavItem`, `isCurrent`,
  `PORTAL_NAV`), `src/server/communications/inbox.ts`, both inbox pages,
  `src/app/portal/page.tsx`, `src/app/portal/profile/page.tsx`. `e2e/shells.spec.ts` asserts
  the portal nav: update its expectations to the new tabs in this ticket (the behaviour
  changed by spec, not a loosened test).
