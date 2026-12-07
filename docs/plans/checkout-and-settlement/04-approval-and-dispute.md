---
type: ticket
id: checkout-and-settlement-04
feature: checkout-and-settlement
status: ready-for-agent
spec: docs/specs/checkout-and-settlement.md
depends_on: [checkout-and-settlement-02, checkout-and-settlement-03]
acs: [AC11, AC12, AC13, AC21]
---

# 04 Submit, dispute, return and approve the settlement with maker-checker (F10.2, A6)

After the exit, staff submit the settlement; the resident reviews it in the portal and can
dispute; an approver (a second person at or above the threshold) approves the recomputed
figures, which posts deductions and the dues offset to the ledger.

## Steps
- **Services** `src/server/settlement/approval.ts`:
  - `submitSettlement` (`EXIT_NOT_CONFIRMED`, inspection required,
    `DEDUCTIONS_EXCEED_DEPOSIT`), `disputeSettlement` (resident only), `returnSettlement`,
    `approveSettlement` (`expectedRefundablePaise`, `SETTLEMENT_CHANGED`,
    `SELF_APPROVAL_NOT_ALLOWED` at or above `APPROVAL_THRESHOLD_PAISE` by R, figures stored,
    one `settlement` ledger transaction through `postTransaction`, `approved` or `closed`);
  - lock order: resident row (billing's `lockResidents`), then the settlement `FOR UPDATE`;
  - audit `settlement.submitted`, `settlement.disputed`, `settlement.returned`,
    `settlement.approved`.
- **Notifications:** append `checkout_update` to `NOTIFICATION_KIND_VALUES` (schema + custom
  migration replacing the check) and `src/lib/notifications.ts` (label "Moving out"),
  classified essential in-app only in the preferences catalogue; `notify()` on submit
  (dedup `settlement:<id>:submitted:<n>`, n = submission count) and approve; fixed sentences,
  no amounts.
- **UI:**
  - stay checkout page: "Submit for approval", the dispute and the staff response,
    "Approve" (shows the threshold note and sends the R it displays) and "Return";
  - Checkout page: tile "Waiting for approval" and the Settlements tab;
  - portal `/portal/checkout`: figures, deductions with evidence links, status, "Dispute"
    while pending, the response (AC21: own only, drafts hidden, checked-out residents allowed).
- **Errors** (append): `EXIT_NOT_CONFIRMED`, `SETTLEMENT_CHANGED` (409).
- **Test helper:** extend the billing invariant helper (or add
  `assertSettlementInvariants(orgId)` in `tests/helpers/`) so Σ receivable accounts for dues
  offsets (and, in ticket 05, refunded credits).
- **Tests:** `tests/db/checkout-approval.test.ts` (AC11 incl. the deduction trigger as
  `app_rw`; AC12 incl. `SETTLEMENT_CHANGED` after a feature 6 payment and the set-once
  figures; AC13 exact postings, `closed` at R = 0, no transaction at Q = O = 0),
  `tests/db/checkout-portal.test.ts` (AC21).

## Notes
- **Shared files:** `schema.ts`, `drizzle/`, `errors.ts`, `audit/actions.ts`,
  `src/lib/notifications.ts`, the communications preferences catalogue, test helpers.
- **Money and approval:** never run headless.
- Record in progress.md the lock order feature 6 uses for payments; if it does not lock the
  resident row, add a concurrency test (approval vs payment) and report it.
