---
type: ticket
id: resident-portal-01
feature: resident-portal
status: ready-for-agent
spec: docs/specs/resident-portal.md
depends_on: []
acs: [AC2, AC3, AC4, AC5]
---

# 01 Portal access phases: current, former, ended (F15.2)

The portal context knows whether the resident is current, a former resident inside the
retention window, or past it; `authorize()` and the shell enforce it. Tested with fixtures, so
it does not wait for feature 7.

## Steps
- **Phase function** (`src/server/residents/portal-access.ts`, pure part in
  `src/lib/portal-access.ts`): `portalAccessOf({ status, lastExitDate, retentionDays,
  timezone, now })` → `{ access, exitDate?, accessUntil?, propertyId? }`. Unit tests for every
  case of AC2 with a fake clock.
- **Context:** `resolvePortalCtx` (`src/server/identity/ctx.ts`) loads, in the same `withUser`
  read or one extra indexed query, the resident's status and last ended stay (`upper(period)`,
  property, its `timezone` and `checkout_retention_days`), and sets `portalAccess`,
  `portalExitDate`, `portalAccessUntil` on the ctx. Staff contexts leave them unset.
- **authorize()** (`src/server/identity/authorize.ts`): after visibility, support and the
  subscription check: `ended` → `NOT_FOUND`; `former` + a write permission other than
  `payment.record` / `checkout.manage` → `FORBIDDEN` "Your stay has ended, so this is
  read-only." Unit tests in `authorize.test.ts`, including the read-only precedence (AC5).
- **Shell:** `src/app/portal/layout.tsx`: the former banner (`role="status"`), no nav when
  `ended`. `getPortalCtx` gains an option (or a sibling `getPortalPageCtx`) that calls
  `notFound()` for `ended` on every page but `/portal`; `/portal` renders the access-ended page
  (`src/components/portal/access-ended.tsx`) with the end date. Contacts on it come in
  ticket 02 (render the property name and address until then).
- Hide refused actions for `former`: "Report a problem" (Home, Complaints), "Reopen" and
  "Confirm" on complaint detail, the profile form, the onboarding prompt.
- **Tests:** `tests/db/portal-access.test.ts`: AC2 (DB part: phase from real rows, retention
  change, new stay), AC3 (each listed action → `FORBIDDEN`, row counts and audit count
  unchanged; `markNotificationsRead` works), AC4 (each route 404 with the unknown-id body;
  actions `NOT_FOUND`), AC5 (read-only and closed, the former precedence). `startOnlinePayment`
  in AC3/AC5 is asserted at the `authorize(ctx, "payment.record")` level until feature 6
  exists; ticket 05 adds the action-level assertion.

## Notes
- **Shared files:** `src/server/identity/authorize.ts`, `ctx.ts`, `get-ctx.ts` (identity owner
  rules: small, additive change; keep the `AuthzCtx` field optional), `src/app/portal/layout.tsx`.
- No migration, no new env key. ADR-029 (proposed) in the spec; the coordinator records it.
- Feature 7 sets `checked_out` and ends the stay; fixtures do that directly here.
