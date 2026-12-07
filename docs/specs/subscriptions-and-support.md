---
type: spec
feature: subscriptions-and-support
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/subscriptions-and-support/
adrs: [ADR-004, ADR-005, ADR-008]
requirements: [F17.1, F17.2, F17.3]
---

# Spec: Subscriptions and support (part 1)

## Problem and why now
The platform has no notion of what an organisation is paying for: any organisation can create
unlimited properties and beds forever, the platform team has no console, and an owner with a
problem has no channel. PRD FR-17: plans with quotas checked on every write, trials, renewal,
a grace period and then read-only on non-payment (never holding resident or safety records
hostage), support cases, and limited, audited support access. Fixed when a Free organisation
can't create an 11th bed, a lapsed one can still read and export but not write, and a support
operator sees an organisation only while its owner has granted access.

Part 2 (organisation export and account closure, the rest of F17.2) needs file storage
(feature `residents`) and the job runner (feature `billing`), so it is specified after them.

## Scope
- **In:**
  - plans (seeded) and subscriptions;
  - trial, grace and read-only computed from dates;
  - quota checks on properties and beds;
  - read-only enforcement;
  - a status banner;
  - the platform console (plans, trials, status, renewal);
  - support cases with messages;
  - time-limited support access grants.
- **Out (explicitly):**
  - charging for the subscription (no SaaS payment integration: a platform admin records
    renewal);
  - organisation export and account closure (part 2);
  - invoices for the subscription;
  - notification emails about expiry (feature `communications`).

## Behaviour (what, not how)

**F17.1: plans, trials, quotas, status, renewal**
- **Plans** are seeded from PRD §12; amounts are hypotheses, shown as "indicative":

  | Plan | Beds | Properties | Indicative price |
  |---|---|---|---|
  | Free | 10 | 1 | ₹0 |
  | Starter | 50 | 1 | ₹399 |
  | Professional | 200 | 3 | ₹999 |
  | Business | 750 | 10 | ₹2,499 |

  Enterprise is "contact us" (no seeded quota).
- **Every organisation has one subscription:**
  - a new owner sign-up starts `trialing` on Professional for `TRIAL_DAYS` (14);
  - existing organisations are backfilled the same way, except the demo organisation, which
    is `active` on Business.
- **Effective status** is computed from the row and the Clock on every read, so no job is
  needed:
  - **trialing:** until `trial_ends_at`;
  - **active:** until `current_period_end`;
  - **grace:** for `GRACE_DAYS` (7) after the trial or period ends;
  - **read_only:** after grace;
  - **closed:** set only by part 2.
- **Quotas** are checked atomically in the same transaction as the write, with the
  organisation's subscription row locked:
  - `createProperty` → `PLAN_LIMIT_PROPERTIES` when non-archived properties would exceed the
    plan;
  - `createRoom` / `addBeds` → `PLAN_LIMIT_BEDS` when non-archived beds would exceed it.
  - Concurrent writes can't both slip past the last slot.
- **Plan & usage page** (`/o/[orgSlug]/plan`, owner and admin):
  - the plan, status and dates;
  - usage bars (beds and properties used of the quota, label + number, never colour alone);
  - a "Contact us to change plan" support link.

**F17.3: grace and read-only, never hostage**
- **Banner:** during `grace` and `read_only` the management shell shows a banner with the date
  and what happens next. `trialing` shows the days left. Text, not colour alone.
- **Read-only:**
  - `authorize()` refuses every **write** permission with `ORG_READ_ONLY` (403); reads and
    exports stay allowed.
  - Residents keep read access to the portal (their profile, documents, later dues and
    receipts).
  - Staff can still read every record.
  - Nothing is deleted or hidden.
- **Write permissions:** a single list in `permissions.ts` marks each permission as read or
  write, and a test pins every permission to one of the two.

**F17.1 / F17.3: platform console** (`platform.manage`: platform_admin)
- **`/platform`:** outside any organisation, for platform roles only (404 for everyone else).
  Lists organisations with plan, effective status, usage and dates; searchable.
- **Actions:**
  - `changePlan(orgId, planCode)` → `PLAN_BELOW_USAGE` if current usage exceeds the new
    plan's quota;
  - `extendTrial(orgId, days ≤ 30)`;
  - `recordRenewal(orgId, periodEnd)` sets `active` with the new period end;
  - `setSubscriptionStatus(orgId, status, reason)` for manual corrections.
  Each is audited in the target organisation's audit log (actor = platform user, role =
  platform role).

**F17.2: support cases** (`support.open`, a new permission: owner and admin; `support.case`: platform roles)
- **Cases:** an owner/admin opens a case (subject, message) from a "Help" item in the shell's
  user menu, and sees their organisation's cases and the thread.
- **Platform side:** platform roles see all cases in `/platform/support`, reply, and set the
  status (`open` / `waiting_on_customer` / `resolved`).
- **Rules:** messages are plain text, at most 5,000 characters. Every message is audited
  without its body; the body lives in the case.

**F17.3: limited, audited support access** (`org.owner` grants)
- **Grant:** the owner grants support access from Settings: an operator email (must hold a
  platform role), hours (1–72), and a reason.
  - It can be revoked at any time.
  - At most one active grant per operator per organisation.
- **While a grant is active and unexpired:**
  - the operator can open `/o/<slug>` with a **read-only support context**: view permissions
    only, never `document.identity.view`, never any write;
  - every page view is logged and audited once per hour (`support.accessed`);
  - the shell shows "Support access (read-only) until …".
- **No grant:** the operator gets the same 404 as any non-member.

## Acceptance criteria
- AC1: (F17.1) Plans are seeded once (migration is idempotent); a new sign-up gets one `trialing`
  Professional subscription ending `TRIAL_DAYS` later; the demo organisation is `active` on
  Business; there is exactly one subscription per organisation (constraint).
- AC2: (F17.1) Effective status on a fake clock: trialing until trial end, grace for `GRACE_DAYS`,
  then read_only; after `recordRenewal`, active until the period end, then grace, then
  read_only — at the exact boundaries.
- AC3: (F17.1, FR-17 AC) On Free (10 beds, 1 property): the 2nd property → `PLAN_LIMIT_PROPERTIES`;
  the 11th bed via `createRoom` or `addBeds` → `PLAN_LIMIT_BEDS` and nothing is created; 4
  concurrent `addBeds` around the limit never exceed it; archived beds and properties don't
  count; after `changePlan` to Starter the same write succeeds.
- AC4: (F17.1) `changePlan` to a plan below current usage → `PLAN_BELOW_USAGE`; every platform
  action needs `platform.manage` (org owner → `FORBIDDEN`), and is audited in the target
  organisation.
- AC5: (F17.3) In `read_only`: every write permission → `ORG_READ_ONLY` (tested across every
  existing write action: properties, inventory, staff, residents when merged), reads succeed,
  the resident portal reads succeed, and no row is changed; the permission list classifies
  every permission (test fails if one is unclassified).
- AC6: (F17.2) An owner opens a case and both sides exchange messages; another organisation's
  case → `NOT_FOUND`; a warden can't open one (`FORBIDDEN`); platform roles see all cases.
- AC7: (F17.3) Without a grant, a support operator gets 404 on the organisation; with an active
  grant they can read pages but every write and ID-document view is refused; after expiry or
  revoke they get 404 again; access is audited (`support.access_granted`,
  `support.access_revoked`, `support.accessed` at most once per hour per operator).
- AC8: (isolation, audit) Every new action with another organisation's ids → `NOT_FOUND`, nothing
  changes; new tenant tables have RLS (`plans` is global, read-only to `app_rw`); every write is
  audited once; the sweep lists every new action.

## Edge cases and failure modes
- **Status boundaries:** a write that starts in `active` and commits after the period ends is
  judged at authorize time (one request).
- **Quota race:** the subscription row lock serialises quota-checked writes within an
  organisation only; other organisations are unaffected.
- **Plan change during a write:** the lock makes the order total.
- **Operator holding several grants:** each organisation's grant is independent.
- **Clock skew:** all dates come from the Clock (database time in production).

## Non-functional
- **getCtx:** still at most 2 queries. The subscription is read in the existing membership
  query.
- **Limits:** `TRIAL_DAYS`, `GRACE_DAYS` and `SUPPORT_ACCESS_MAX_HOURS` (72) come from the env
  module.
- **Accessibility:** 320 px, keyboard, and the banners readable by screen readers
  (`role="status"`).

## Decisions
- **No subscription job:** effective status is computed, not stored. A row stores only the plan
  and its dates; feature 5's job runner is not needed.
- **`support.open` is a new organisation permission** for owner and admin (doc 03 §3.5 row added),
  because the matrix had only the platform side.
- **Read-only lives in `authorize()`:** every entry point already calls it, so later features
  are covered without extra code. Each new permission must be classified, and the
  classification test fails until it is.
