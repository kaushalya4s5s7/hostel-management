---
type: ticket
id: resident-portal-06
feature: resident-portal
status: ready-for-agent
spec: docs/specs/resident-portal.md
depends_on: [resident-portal-05]
acs: [AC1, AC15, AC16, AC17, AC18]
---

# 06 Isolation sweep, accessibility, the F15 journey, demo and docs

Proves "other resident data denied" across every new read and route, the portal's WCAG 2.2 AA
floor at 320 px, and the PRD's journey; seeds the demo and writes the docs.

## Steps
- **Access (AC1):** `tests/db/portal-pages.test.ts` or `e2e/http.spec.ts` cases: each new page
  signed out → `/sign-in?next=`, each staff role → 404, resident → 200.
- **Isolation (AC15):** `tests/db/portal-isolation.test.ts`: residents A, B (org 1) and C
  (org 2); every new service and route called as A with B's and C's ids → the unknown-id 404 /
  `NOT_FOUND`; lists never contain B's rows; an RLS-only check (query as A's organisation with
  the application filter removed) sees no org 2 rows. Append the new actions to
  `tests/db/isolation-and-audit.test.ts` (`updateProperty` contact fields, `payDuesOnline`).
- **Accessibility (AC16):** extend `e2e/accessibility.spec.ts` (or a new
  `e2e/portal.spec.ts`) with axe at 320 and 1280 px, light and dark, for every portal page in
  the spec's list, the no-sideways-scroll check, a 44 × 44 px target check on links and
  buttons, and keyboard-only completion of the pay flow and the complaint form.
- **Journey (AC17):** `e2e/portal.spec.ts`: demo resident pays one invoice on the simulated
  checkout, sees the receipt and the lower dues, raises a complaint; no staff session.
- **Demo (AC18):** in the existing demo seeders (append, idempotent): property office
  contacts, an open invoice and a receipt for the demo resident (through feature 6's seed if
  it has one), a former resident (status `checked_out`, last stay ended inside the window).
  Extend `tests/db/demo*.test.ts` for a second seed changing nothing.
- **Docs:** ARCHITECTURE (portal pages, the access phase, "where do I change"), README feature
  list and demo, GLOSSARY (*Portal access phase*, *Former resident*), doc 01 §1.6 A140–A146
  (coordinator renumbers), doc 03 (documents route change, `updateProperty` fields, former
  `FORBIDDEN` message), doc 04 (`properties` contact columns), tech debt ids TD140–TD144 /
  KD140–KD144 if any. The ADR is recorded by the coordinator from the spec's proposal.

## Notes
- Runs the Playwright suite once for the feature (verify per spec, not per ticket).
- **Shared files:** `tests/db/isolation-and-audit.test.ts`, demo seeders, `e2e/*`, the docs
  above (append rows only).
