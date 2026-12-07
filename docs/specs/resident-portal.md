---
type: spec
feature: resident-portal
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/resident-portal/
adrs: [ADR-005, ADR-009, ADR-011, ADR-013]
requirements: [F15.1, F15.2, F8.1, N4, N6, N13]
---

# Spec: Resident portal

## Problem and why now
Residents still depend on the office for basic facts: which bed they are in, what they owe,
how to pay, where their agreement is and whom to call. Earlier features each added one piece
of the portal: the shell and Profile (identity-and-access), onboarding (residents), the bed on
Home (allocation-and-check-in), Complaints (maintenance), Invoices and their PDF (billing) and
the Inbox (communications). PRD FR-15 asks for one responsive portal with "home, room details,
payments, dues, complaints, notices, agreements, receipts and support contacts", "own records
only" and "post-checkout restricted document access for configured retention". Its acceptance
criterion: "Resident completes payment and complaint without staff intervention; other resident
data denied."

Feature 9 comes after the features it shows: payments (feature 6) supplies dues, online payment
and receipts, and checkout (feature 7) makes residents `checked_out`. This spec finishes F15 on
top of them.

This is fixed when:
- a resident sees their room, dues, invoices, receipts, documents, announcements and the
  office's contacts from the portal at 320 px;
- they pay their dues online and raise a complaint without staff help;
- after checkout they keep read access to their money records and documents for the
  property's `checkout_retention_days`, and then lose it;
- every other resident's record is a 404.

## What already exists (not rebuilt here)
| Piece | Built by | Where |
|---|---|---|
| Portal shell, bottom nav, `getPortalCtx` (resident membership; anyone else → 404), demo and closed notices | identity-and-access, subscriptions part 2, app-redesign | `src/app/portal/layout.tsx`, `src/components/shell/portal-nav.tsx`, `nav-items.ts` `PORTAL_NAV` |
| Profile: own details, emergency contact, security, preferences link, theme, sign-out | identity-and-access, residents | `/portal/profile` |
| Resumable onboarding (details, ID proof and agreement upload, rules) | residents | `/portal/onboarding` |
| Home: registration prompt, own bed or expected arrival, empty state | allocation-and-check-in | `/portal` |
| Complaints: list, raise (photos), detail, confirm resolution, reopen | maintenance | `/portal/complaints/**` |
| Invoices: own list, detail with lines and adjustments, PDF route | billing | `/portal/invoices/**`, `GET /api/invoices/:id/pdf` |
| Inbox: notifications incl. announcements, read/unread, preferences | communications | `/portal/inbox/**` |
| Read-only and closed organisations: portal reads work, writes → `ORG_READ_ONLY` | subscriptions part 2 | `authorize()` |

## Scope
- **In:**
  - the **portal access phase** (current, former, ended) computed per request, enforced in
    `authorize()` and the portal shell (F15.2);
  - **Home** rebuilt as the resident's summary: bed, dues, open complaints, latest
    announcements, quick links, and the former-resident variant;
  - **My room** (`/portal/room`): the bed, room, property and stay terms, and the stay history;
  - **Payments** (`/portal/payments`): dues, open invoices, "Pay online" through feature 6's
    `startOnlinePayment`, the return page, and the own receipts list (`/portal/receipts`);
  - **Documents** (`/portal/documents`): the resident's own documents with download, plus
    links to invoices, receipts and (feature 7) the settlement statement;
  - **Contact the office** (`/portal/contacts`): per-property contact fields **[added]**,
    edited in property settings;
  - **Announcements** filter in the inbox (PRD "notices"; GLOSSARY: an *announcement*, not a
    *notice*);
  - the bottom navigation reorganised for these pages;
  - mobile first at 320 px, WCAG 2.2 AA, on the app-redesign design system;
  - the permission/isolation sweep, demo data and docs.
- **Out (explicitly):**
  - payments, receipts, the dues function, the provider adapter, webhooks and the simulated
    checkout (feature 6). This spec only calls them;
  - giving notice, the settlement statement, disputes and `confirmExit` (feature 7). This
    spec only links to feature 7's portal screens and reads `residents.status = 'checked_out'`;
  - dues reminders (communications part 2, feature 11);
  - a resident uploading new documents outside onboarding; roommate names or contacts;
  - a parent/guardian portal (PRD P2), native apps, offline mode;
  - a resident belonging to several organisations choosing between them (the portal keeps
    showing the first, as today).

## Behaviour (what, not how)

**Words (GLOSSARY, with this feature's additions):**
- *Portal access phase* **[added]**: `current`, `former` or `ended`, computed for every portal
  request from the resident's record:
  - `current`: the resident's status is `prospect`, `active` or `notice`, or the user has a
    resident membership without a linked resident record yet;
  - `former`: the status is `checked_out` and today, in the property's time zone, is before
    *exit date* + the property's `checkout_retention_days`. The exit date is the end of the
    resident's last ended `stay` (`upper(period)`), and the property is that stay's;
  - `ended`: `checked_out` and the window has passed, or `checked_out` without an ended stay.
  - Nothing is stored: a changed `checkout_retention_days` applies at once, and a resident who
    is given a new stay (status `active` again) is `current` again.
- *Resident's property* (as communications A90): the active stay's property, else the
  preferred property, else (former) the last stay's property.
- *Dues*, *amount due*, *advance credit*, *receipt*: GLOSSARY, as feature 6 defines them.

**Permissions** (doc 03 §3.5; no new permission):

| Need | Permission | Resident grant |
|---|---|---|
| Room, stay history, own documents | `resident.view` / `document.identity.view` | ◐ own |
| Dues, invoices, receipts | `ledger.view` | ◐ own |
| Pay online | `payment.record` | ◐ pay own dues |
| Complaints | `ticket.view` / `ticket.manage` | ◐ own |
| Contacts of the resident's property | none: the portal context and the resident's property decide | — |
| Edit the property's contacts (staff) | `property.manage` | — |

**Access phase rules** (ADR-029 (proposed), below):
- `AuthzCtx` gains `portalAccess?: "current" | "former" | "ended"`, set only by the portal
  context. `authorize()` checks, after visibility, support and the subscription status:
  - `ended` → every permission is `NOT_FOUND` (nothing of the organisation is visible);
  - `former` and a write permission other than `payment.record` and `checkout.manage` →
    `FORBIDDEN` "Your stay has ended, so this is read-only." Former residents can still pay
    what they owe and, through feature 7, dispute their settlement;
  - reads are unchanged.
- Self actions that need no permission (marking notifications read, notification
  preferences, theme, sign-out, account security) keep working while `former`.
- A read-only or closed organisation answers `ORG_READ_ONLY` before the former check, so the
  message names the organisation's state.
- The shell, when `ended`: `/portal` shows the **access-ended page** ("Your access to <org>
  ended on <date>.", the office contacts of the last property, sign-out). Every other portal
  page is the not-found page; the bottom nav is hidden.
- The shell, when `former`: a `role="status"` banner on every page: "You checked out on
  <exit date>. You can see your payments and documents until <window end>." Buttons that
  start refused writes are not rendered ("Report a problem", "Reopen", "Edit details",
  onboarding).

**Home** (`/portal`), top to bottom, each block omitted when it has nothing to show:
- the registration prompt (unchanged);
- **bed card**: expected arrival or current bed (unchanged copy), linking to My room; for a
  former resident "You stayed in room 204, bed B until 31 Jan 2027";
- **dues card**: dues in rupees, the earliest due date of an open invoice, "Overdue" as text
  when one is past due, and "Pay now" (→ `/portal/payments`); "You're all paid up" at zero;
  an advance credit as "Credit: ₹…";
- **complaints card**: the count of open complaints and the newest one's status, "Report a
  problem" (not for former);
- **announcements**: the latest three announcements addressed to the resident (title, date,
  "Urgent" as text), each opening the inbox item, and "All announcements";
- **quick links**: My room, Documents, Contact the office;
- for a resident without any stay: the existing empty state ("Your hostel will appear here").

**My room** (`/portal/room`):
- property name and address, block and floor, room number, room type and its capacity
  ("3-bed room"), amenities, bed code;
- the stay terms (snapshot): since (check-in date) or "from" (expected arrival), monthly rate,
  deposit, billing cycle, the property's notice period ("Give 30 days' notice");
- stay history: own past stays (property, room, bed, from–to, "Transferred" / "Ended"),
  newest first;
- no other resident's name, phone or bed status, ever;
- empty state when there is no stay; former: the last stay, read-only.

**Payments** (`/portal/payments`, nav "Payments"):
- **Dues summary:** dues, advance credit, the number of open invoices;
- **Open invoices:** non-void invoices with an amount due > 0, oldest due date first: number,
  period or kind, due date, amount due, "Overdue" as text; each links to the existing invoice
  page; a checkbox per invoice, all selected by default;
- **"Pay ₹<sum> online":**
  - calls feature 6's `startOnlinePayment({ invoiceIds, idempotencyKey })`; the key is made
    once per rendered form, so a double tap or a retry creates one order;
  - on success the browser goes to the provider's checkout URL (the simulated provider's
    `/api/simulated-provider/checkout/:orderId` in development, test and demo);
  - the provider returns to `/portal/payments/return?payment=<id>`: "Payment received" with
    the receipt link once the verified webhook marked it `succeeded`; "We're confirming your
    payment" while `pending` (the page re-checks every 3 s for up to 60 s, then says it will
    appear on Payments); "The payment didn't go through" with "Try again" when `failed`;
  - `NOTHING_DUE` → "There's nothing to pay right now." and the list refreshes;
  - `PROVIDER_UNAVAILABLE` → "Online payment isn't available right now. You can pay at the
    office." with the office contacts;
  - another resident's invoice id or a void one → `NOT_FOUND`, nothing written;
  - read-only or closed organisation: the button is replaced by the read-only notice; the
    action answers `ORG_READ_ONLY`;
- **Links:** "All invoices" (`/portal/invoices`) and "Receipts" (`/portal/receipts`).
- **Receipts** (`/portal/receipts`): own receipts newest first (number, date, amount, method,
  the invoices it paid), each with "Download receipt" through feature 6's receipt route; 20
  per page.

**Documents** (`/portal/documents`):
- own documents (`id_proof`, `agreement`, `photo`) that are not `pending_upload`, newest first:
  kind label, file name, uploaded date, status as text ("Verified", "Rejected: <reason>",
  "Waiting for review");
- **Download** through the existing `GET /api/documents/:id?org=<slug>`, which now also
  serves a resident their **own** documents (302, 60 s presigned attachment). Downloading an
  own ID proof writes `document.viewed`, like staff. Before, a resident had no download of
  their own documents (residents spec; this replaces it **[added]**);
- sections linking to Invoices, Receipts and, when feature 7 has produced one, the settlement
  statement;
- empty state: "Your documents will appear here after registration."

**Contact the office** (`/portal/contacts`) **[added]**:
- the resident's property: name, address, office phone (a `tel:` link), office email
  (`mailto:`), office hours, and an emergency phone shown first when set;
- "Report a problem" (→ new complaint; not for former);
- a property without contacts: "Ask at the front desk of <property>." and the address;
- a resident with no property at all: "Your hostel's contacts will appear here once you have a
  bed."
- **Staff side:** property settings (`property.manage`) gain an "Office contacts" group:
  `office_phone` and `emergency_phone` (E.164, the residents' phone rule), `office_email`
  (email), `office_hours` (≤ 120 characters). All optional. Saving goes through the existing
  `updateProperty`, which audits `property.updated` with before/after.

**Announcements:** the inbox gains a filter "Announcements" (`?filter=announcements`, kinds
`announcement` and `announcement_urgent`) next to "Unread only", for staff and residents (one
service). A former resident's inbox keeps its past notifications (the audience already excludes
`checked_out`).

**Navigation** (`PORTAL_NAV`, five tabs, each ≥ 44 px):
Home · Payments · Complaints · Inbox · Profile.
- "Payments" is current on `/portal/payments/**`, `/portal/invoices/**` and
  `/portal/receipts/**` (a nav item gains optional extra prefixes);
- My room, Documents and Contact the office are reached from Home's quick links and from
  Profile's list;
- `ended`: no nav.

**Screens and states** (design system of app-redesign: `PageHeader`, `StatTile`,
`EmptyState`, `rounded-panel` cards, tokens, Bricolage/Instrument type):
- every page: loading skeleton (`loading.tsx`), empty state, error (the portal error boundary
  with "Try again"), success; money `formatPaise` (en-IN), dates `formatDay`;
- status always as text, never colour alone; focus visible; targets ≥ 44 px; no sideways
  scroll from 320 px; no inline `style` attributes (CSP), except the nav's existing grid.

**Audit:** no new audit action. Writes: `property.updated` (contacts), `document.viewed` (own
ID proof), and feature 6's payment rows. Portal reads are not audited.

**Errors (deltas against doc 03 §3.3/§3.6):**
- No new code. `FORBIDDEN` gains the message for a former resident; `NOT_FOUND` covers the
  ended phase.
- **Changed route:** `GET /api/documents/:documentId?org=` also admits the document's own
  resident through the portal context.
- **Changed action:** `updateProperty` accepts the four contact fields.
- **Used, not defined here:** `startOnlinePayment` (feature 6, doc 03 §3.3), the receipt route
  and the simulated checkout (feature 6).

## Acceptance criteria
- AC1: (F15.1, resident only) Signed out, every new portal page (`/portal/room`,
  `/portal/payments`, `/portal/payments/return`, `/portal/receipts`, `/portal/documents`,
  `/portal/contacts`) redirects to `/sign-in?next=<path>`; a signed-in owner, admin, warden,
  accountant or maintenance member without a resident membership gets 404 on each; the
  resident gets 200.
- AC2: (F15.2, unit + DB) The access phase, with a fake clock in the property's time zone:
  - `prospect`, `active`, `notice`, and a resident membership without a resident record →
    `current`;
  - `checked_out` with the last stay ending 31 Jan and `checkout_retention_days` 90 →
    `former` through 30 Apr, `ended` from 1 May;
  - retention 0 → `ended` on the exit date;
  - changing the property's retention to 200 makes the same resident `former` again on the
    next request;
  - a `checked_out` resident given a new active stay is `current`;
  - `checked_out` without an ended stay → `ended`.
- AC3: (F15.2, former) For a `former` resident:
  - Home, My room, Payments, Invoices, Receipts, Documents, Contacts, the inbox and past
    complaints render (200) with the former banner;
  - `createTicket`, `confirmResolution`, `reopenTicket`, ticket photo upload,
    `updateOwnProfile` and `saveOnboardingStep` answer `FORBIDDEN` with the former message;
    no row and no audit row is written;
  - `startOnlinePayment` for their own open invoice is not refused by the phase, and
    `markNotificationsRead` works;
  - Home renders no "Report a problem" and Profile no edit form.
- AC4: (F15.2, ended) For an `ended` resident:
  - `/portal` renders the access-ended page with the end date and the last property's
    contacts, and no bottom nav;
  - every other portal page → 404;
  - `GET /api/documents/:id`, `/api/invoices/:id/pdf`, `/api/ticket-photos/:id` and feature
    6's receipt route for their own records → 404 with the same body as an unknown id;
  - every portal action → `NOT_FOUND`, nothing written.
- AC5: (F17.3, read-only) In a `read_only` and in a `closed` organisation, a current resident's
  portal pages render; `startOnlinePayment`, `createTicket` and `updateOwnProfile` answer
  `ORG_READ_ONLY`; Payments shows the read-only notice instead of the pay button. A former
  resident in a read-only organisation gets `ORG_READ_ONLY`, not the former message.
- AC6: (F15.1 room details) My room shows, for a checked-in resident, the property, address,
  block, floor, room, room type with capacity, amenities, bed, check-in date, monthly rate,
  deposit, billing cycle and notice days from the stay's snapshot; an expected arrival shows
  "from <date>"; after a transfer the history lists both stays newest first. The page's HTML
  contains no other resident's name or phone, even when the room has other occupants.
- AC7: ([added] contacts) An owner saves office phone `+919812345678`, office email,
  office hours and emergency phone in property settings → one `property.updated` audit row
  with before/after; an invalid phone or email → `VALIDATION_FAILED` on that field, nothing
  saved; a warden → `FORBIDDEN`. `/portal/contacts` shows the resident's property's contacts
  with `tel:` and `mailto:` links, emergency first; with none set it shows the front-desk
  sentence; a resident with no property shows the "once you have a bed" sentence; a resident
  whose active stay is in P2 but preferred property is P1 sees P2's contacts.
- AC8: (F15.1 agreements, own records) `/portal/documents` lists the resident's own
  agreement, ID proof and photo (not pending uploads) with their status text.
  `GET /api/documents/:id?org=` as that resident:
  - for their own agreement → 302 to a 60 s attachment URL; for their own ID proof → 302 and
    one `document.viewed` audit row;
  - for another resident's document of the same organisation, another organisation's, a
    pending upload or an unknown id → 404 with one identical body;
  - staff downloads behave as before (the residents tests stay green unchanged).
- AC9: (F15.1 dues; depends on feature 6) Payments shows dues equal to feature 6's dues for the
  resident, the advance credit, and the open invoices (amount due > 0, not void) oldest due
  first with "Overdue" as text for past-due ones; with zero dues it shows "You're all paid
  up" and no pay button. Home's dues card shows the same figure.
- AC10: (F15 AC "completes payment", F8.1, retry; depends on feature 6) With the simulated
  provider:
  - "Pay online" for two selected invoices calls `startOnlinePayment` once and redirects
    (303) to the provider checkout; paying there and the signed webhook make the return page
    show "Payment received" with the receipt link, and both invoices' amount due 0;
  - submitting the same form twice (same idempotency key) creates one payment and one order;
  - a failed checkout shows "didn't go through" and "Try again" with a new key;
  - a pending payment shows "We're confirming your payment";
  - an invoice id of another resident in the list → `NOT_FOUND` and no payment row;
  - `PROVIDER_UNAVAILABLE` (provider stubbed to fail) shows the pay-at-the-office text and the
    contacts; `NOTHING_DUE` shows "There's nothing to pay right now."
- AC11: (F15.1 receipts; depends on feature 6) `/portal/receipts` lists only the resident's
  own receipts newest first, 20 per page, each with its number, date, amount, method and paid
  invoices; its download link uses feature 6's route; another resident's receipt id through
  that route → 404.
- AC12: (F15.1 home) Home, for fixtures in each state, shows: prospect without a stay → the
  empty state; expected arrival → "Your bed from <date>"; checked in with dues → bed, dues
  card with "Pay now", open complaints count, latest three announcements newest first with
  "Urgent" as text; former → the former bed sentence and banner and no complaint action. Each
  card's link goes to its page.
- AC13: (F15.1 notices = announcements) The inbox filter "Announcements" lists only
  `announcement` and `announcement_urgent` notifications of the caller in this organisation,
  20 per page, combinable with "Unread only", for a resident and for a staff member.
- AC14: (navigation) `PORTAL_NAV` is Home, Payments, Complaints, Inbox, Profile;
  `aria-current="page"` is on Payments for `/portal/payments`, `/portal/invoices/<id>` and
  `/portal/receipts`; Profile lists My room, Documents and Contact the office.
- AC15: (F15 AC "other resident data denied", invariant 5) For residents A and B of
  organisation 1 and resident C of organisation 2, every new read service and route called as
  A with B's or C's ids (stay, invoice, receipt, document, ticket, notification) → 404 /
  `NOT_FOUND` with the same body as an unknown id; A's lists never contain B's rows; with RLS
  only (application filter bypassed in the test), A's organisation context sees none of
  organisation 2's rows. New actions are added to `tests/db/isolation-and-audit.test.ts`.
- AC16: (N13, WCAG 2.2 AA, Playwright) Every portal page (Home in each state, My room,
  Payments, return, Receipts, Invoices, Documents, Contacts, Complaints, Inbox, Profile, the
  access-ended page) has no serious or critical axe violation (wcag2a/aa, 21aa, 22aa) in light
  and dark at 320 and 1280 px, no sideways scroll at 320 px, every interactive target at least
  44 × 44 px, and the pay flow and the complaint form are completed by keyboard alone.
- AC17: (F15 AC journey, Playwright) The demo resident signs in, pays one open invoice online
  through the simulated provider, sees the receipt on Receipts and dues reduced on Home, then
  raises a complaint and sees it on Complaints; no staff session is used.
- AC18: (demo) `pnpm db:seed-demo` gives the demo property office contacts, the demo resident
  at least one open invoice and one receipt, and a `former` demo resident (checked out within
  the retention window) whose portal shows the former banner; seeding twice changes nothing.

## Edge cases and failure modes
- **Webhook later than the return:** the return page says "confirming"; Payments and Home
  read the payment's state, never the redirect, so a closed tab loses nothing.
- **Provider redirect for a payment of another resident:** `?payment=<id>` of someone else →
  the return page shows the not-found page.
- **Paying an invoice that was voided or paid meanwhile:** feature 6 answers `NOTHING_DUE` or
  `NOT_FOUND`; the page refreshes the list.
- **Retention changed while a resident is former:** applied at the next request (AC2).
- **Several resident memberships:** the first organisation by name, as today.
- **Resident without a linked record** (membership but invitation not linked): `current`; Home
  shows the empty state, other pages their empty states, never an error.
- **Exit day in another time zone:** the phase uses the stay's property time zone.
- **An ID proof is rejected and re-uploaded:** both appear, newest first, each with its status.
- **Many records:** receipts and the inbox page at 20; invoices keep billing's 200 cap; Home
  queries are bounded (3 announcements, 1 complaint, counts).
- **Feature 6 missing at build time:** ticket 04 waits; Home's dues card is added by it.

## Non-functional
- **Latency** (doc 10 §10.1): Home p95 ≤ 500 ms on the demo data, through one `withTenant`
  transaction for its reads (no N+1); the access phase adds one indexed query to the cached
  portal context.
- **Limits from env:** no new key. Uses `checkout_retention_days` (per property, existing),
  feature 6's `PAYMENT_PROVIDER` and webhook keys, and `GRACE_DAYS` (unchanged).
- **Accessibility:** AC16; labels for every checkbox ("Pay INV-000123, ₹9,000.00"); the
  return page's status in `role="status"`; reduced motion respected.
- **Privacy (N6):** no other resident's personal data in any portal response; logs carry ids,
  never names or phones; document URLs expire in 60 s.
- **Observability:** the pay action logs `payment.start` with the payment id and outcome code.

## Decisions taken (coordinator to confirm)
| Question | Decision | Reason |
|---|---|---|
| What is a "former" resident and how long do they keep access? | `checked_out` + today < exit date + the last stay's property `checkout_retention_days` (default 90, already in property settings); computed per request, never stored | PRD FR-15 "configured retention"; the column exists since properties-and-inventory |
| What can a former resident do? | Read money records, documents, room history, past complaints and inbox; pay remaining dues; dispute a settlement (feature 7); nothing else | F15.2 "restricted document access"; paying what is owed helps both sides |
| After the window? | `/portal` shows an access-ended page with office contacts; everything else 404 | A dead end without a way to reach the office is worse than a short page |
| Where is the rule enforced? | In `authorize()` through `ctx.portalAccess`, plus the shell | One check every action and route already calls (ADR-005); pages alone would leak through actions |
| Error code for a former resident's write | `FORBIDDEN` with its own message, no new code | The record is visible, the action isn't allowed: exactly `FORBIDDEN` (doc 03 §3.6) |
| PRD "notices" | Announcements (GLOSSARY: *notice* is checkout); an inbox filter plus Home's latest three, no new page | Announcements already land in the inbox (communications) |
| Support contacts | Four optional columns on `properties` **[added]**, edited in property settings | No contact data exists; staff emails/phones must not be exposed by default |
| Navigation | Five tabs: Home, Payments, Complaints, Inbox, Profile; Room, Documents, Contacts via Home and Profile | Six or more tabs fall under 44 px at 320 px |
| Own document download | Allowed for the resident's own documents, ID proof view audited | F15 "agreements"; residents spec deferred it to Phase 1's portal |
| Pay while the organisation is read-only | Refused (`ORG_READ_ONLY`), as every write | `payment.record` is a write in `PERMISSION_KIND`; changing it is feature 6/17's call (open for the coordinator) |
| Roommates | Never shown | "Other resident data denied" (F15 AC) |
| Requirement and debt ids | Provisional A140–A146, TD140–TD144 / KD140–KD144; the coordinator renumbers at merge | Features 6 and 7 are specified in parallel and may take the next numbers |

**Register** (doc 01 §1.6, ticket 06 writes them):
- **A140**: portal access phases and the former-resident rule.
- **A141**: the access-ended page.
- **A142**: property office contacts.
- **A143**: own document download by the resident.
- **A144**: announcements as the portal's "notices".
- **A145**: the five-tab portal navigation.
- **A146**: paying online is refused while the organisation is read-only.

**ADR-029 (proposed): Portal access phases.**
- **Status:** Proposed (resident-portal spec).
- **Derived from:** F15.2; ADR-005; subscriptions part 2 (`subscriptionStatus` in `AuthzCtx`).
- **Context:** After checkout a resident must keep restricted access for a per-property
  retention period and then lose it. Memberships can't simply be revoked at checkout (that
  would end access at once), and a stored "access until" date would go stale when staff
  change the retention.
- **Decision:** The portal context computes `portalAccess` (`current` / `former` / `ended`)
  per request from the resident's status, their last ended stay and its property's
  `checkout_retention_days`. `authorize()` enforces it after the subscription check:
  `ended` → `NOT_FOUND` for everything; `former` → `FORBIDDEN` for write permissions except
  `payment.record` and `checkout.manage`. The membership stays active; nothing is stored.
- **Alternatives:** revoke the membership at checkout (no retention); a stored
  `portal_access_until` column (stale on policy change, needs a job); page-level checks only
  (actions and file routes would leak).
- **Consequences:** One more indexed query in the cached portal context; staff contexts are
  untouched (`portalAccess` unset); feature 7 only has to set `checked_out` and end the stay.

## Dependencies on unbuilt features
- **Feature 6 (payments-and-ledger):** `startOnlinePayment`, the dues function, own payment
  and receipt reads, the receipt download route, the simulated checkout and webhook. Ticket
  04 and AC9–AC11, AC17 wait for it. The names used here follow doc 03; the coordinator
  reconciles them with feature 6's spec.
- **Feature 7 (checkout-and-settlement):** sets `checked_out` and ends the stay; owns giving
  notice, the settlement statement and disputes in the portal. Tickets 01–03 test the former
  and ended phases with fixtures (status and stay set directly), so they don't wait for it.
  Ticket 03 links the settlement statement only if feature 7 has merged.
