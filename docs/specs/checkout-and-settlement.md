---
type: spec
feature: checkout-and-settlement
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/checkout-and-settlement/
adrs: [ADR-005, ADR-006, ADR-007, ADR-008, ADR-011, ADR-023, ADR-024]
requirements: [F10.1, F10.2, F10.3, F15.2, N2, N4, N8, A6]
---

# Spec: Checkout and settlement

## Problem and why now
A resident who leaves today is handled on paper. The office writes down when notice was given
(and argues about it later), walks the room, keeps part of the deposit for a broken chair and
the last month's dues, and pays the rest out of the cash box. Nobody can show afterwards why
8,000 came back instead of 10,000. The bed stays "occupied" on the board until someone
remembers to free it. PRD FR-10 asks for:
- a timestamped notice and a departure date computed from the policy notice period;
- a room inspection and itemised deductions;
- an approval request, a refund record and the bed's release;
- the original notice preserved, a dispute route, refund ≤ refundable balance, and physical
  exit (not notice) ending occupancy;
- "deposit 10000 minus 2000 authorised deductions yields 8000 refundable; duplicate refund
  prevented. Negative permission and retry tests pass; important changes are auditable."

Stays (feature 4), invoices and the ledger core (feature 5) and payments (feature 6) are what a
settlement reads, so checkout comes next. It closes the resident lifecycle that the pilot
journey "full billing cycle and checkout without a parallel spreadsheet" (PRD §14) needs.

This is fixed when:
- a resident gives notice in the portal and the office sees the computed exit date;
- the warden records the inspection and deductions with evidence, and confirms the physical
  exit; the bed turns Cleaning on the board and the last days are billed or credited;
- an accountant approves the settlement (a second person at or above the threshold) and
  records one refund; the ledger shows deposit held, deductions, dues offset and refund, and
  the resident sees the same figures and can dispute them before approval.

## Scope
- **In:**
  - notices: submit (resident or staff on their behalf), withdraw, the original preserved, the
    computed exit date from the property's `notice_days`;
  - physical exit: ends the stay, the bed becomes `cleaning`, the resident `checked_out`, and the
    final billing (credits for days billed after the exit, the last unbilled days invoiced);
  - the inspection (checklist and notes) and itemised deductions with optional evidence files;
  - the settlement: live figures from the ledger, submit, return, dispute, approve with
    maker-checker, the ledger postings at approval;
  - one refund per settlement, recorded (not paid out by the platform);
  - in-app notifications to the resident when a settlement is submitted, approved and refunded;
  - the staff Checkout section, the resident page's Checkout panel and the portal's Checkout
    page;
  - permissions (one new read permission), isolation, audit, read-only, export-registry
    entries, the demo seed.
- **Out (explicitly):**
  - paying refunds through the payment provider (refunds are recorded; payouts are manual, as
    doc 01 §1.6 rules out live settlement). No provider refund API.
  - a settlement statement PDF and email (TD120). The portal page is the resident's record.
  - FR-27 inspection depth: move-in baselines, consent rules for photos, resident
    acknowledgement of the checklist (Phase 2).
  - FR-26 cleaning tasks: the bed becomes `cleaning`; staff mark it ready with the existing
    `setBedCondition` (feature 2). No housekeeping task is created (TD121).
  - post-checkout portal restrictions after `checkout_retention_days` (feature 9, F15.2). A
    checked-out resident keeps portal access in this feature.
  - archiving a resident profile after checkout (the residents spec deferred it; TD122).
  - collecting dues left over after the deposit is used up: they stay ordinary dues, collected
    through payments (feature 6).
  - Playwright tests (standing rule, docs/plans/PARALLEL.md).

## Dependencies
- **Feature 6 `payments-and-ledger` must be merged before ticket 03.** Settlement figures read
  `dues` (Σ `receivable`) and `deposit held` (−Σ `deposit_liability`) for a resident, as doc 04
  §4.2.6 defines them. Payments move `receivable`; without them every test resident would owe
  every invoice. This spec assumes the ledger exactly as doc 04 describes: the accounts of
  ADR-006, append-only transactions summing to zero, `cash_clearing +P / receivable −P` for a
  payment, `receivable +D / deposit_liability −D` when a deposit invoice is issued (billing
  already posts this). If feature 6 exposes a balance read, ticket 03 uses it; otherwise it adds
  `residentBalances(tx, residentId)` in `src/server/ledger/balances.ts` (see ticket 03).
- **Billing seams (built):** `reconcileEndedStay` (A82) and the engine's single-resident billing
  (`billChunk`). Ticket 02 adds one billing function, `finalizeEndedStay`, that combines them.
- **Communications (built):** `notify()` and the `notifications` table; this feature adds one
  notification kind.

## Behaviour (what, not how)
**Words** (GLOSSARY "Checkout", with this feature's additions):
- *Notice*: a resident's timestamped intention to leave; its original is never changed.
- *Computed exit date*: the notice's submission date (property time zone) + the property's
  `notice_days`. *Intended exit date*: the date the resident names (optional).
- *Physical exit*: the confirmed actual departure; it ends the stay and the occupancy.
- *Inspection*: the checklist and notes recorded on the settlement.
- *Deduction*: an itemised, evidenced amount kept from the deposit.
- *Dues offset* **[added word]**: the part of the deposit that pays the resident's dues.
- *Credit due* **[added word]**: what the organisation owes the resident besides the deposit
  (dues below zero, typically a stay credit after an early exit).
- *Refundable balance*: deposit held − deductions − dues offset + credit due; never negative.
- *Refund*: the recorded payout of the refundable balance; at most one per settlement.

**Permissions** (doc 03 §3.5; one new read permission, `checkout.view`):

| Permission | Who | What it allows here |
|---|---|---|
| `checkout.view` **[added]** (read) | owner, admin, warden, accountant ●; resident ◐ own | Every checkout read: lists, notice, settlement figures, evidence files |
| `checkout.manage` | owner, admin, warden ●; resident ◐ own | Submit/withdraw notice; staff also prepare, submit, confirm exit, upload evidence; a resident also disputes |
| `settlement.approve` | owner, accountant | Approve or return a settlement |
| `settlement.refund` | owner, accountant | Record the refund |

- Maintenance holds none: no nav section, 403 on pages, `FORBIDDEN` on actions.
- An accountant has no `checkout.manage`: they can't record a notice, an inspection or an exit.
- A warden has no `ledger.view`; `checkout.view` shows them the settlement's figures (deposit
  held, dues, deductions, refundable) but not the resident's ledger.
- `checkout.view` is a read, so a read-only organisation still sees everything. It joins
  `SUPPORT_VIEW_PERMISSIONS`; a support operator still gets 404 on evidence files.
- `checkout.manage`, `settlement.approve` and `settlement.refund` are `write` already, so a
  read-only or closed organisation gets `ORG_READ_ONLY` on every checkout write, the resident's
  notice and dispute included.
- Property scope applies: a notice, stay or settlement of a property outside the caller's scope
  is `NOT_FOUND`. A resident sees only their own (ownership, not scope).
- Resident-only acts: `disputeSettlement` is refused to staff (`FORBIDDEN`). A resident may
  withdraw only a notice they submitted themselves (`FORBIDDEN` for one staff recorded).

### F10.1 Notice
- **Submit** (`submitNotice` ✱, `checkout.manage`):
  - input: `stayId` (staff; a resident's own current checked-in stay is implied when absent),
    `intendedExitDate?` (≥ today in the property's time zone), `reason?` (≤ 500 characters;
    **required** when staff submit on the resident's behalf), `idempotencyKey`;
  - only a checked-in, active stay (`kind = stay`, `checked_in_at` set, not ended) takes a
    notice; a hold or an expected arrival → `INVALID_TRANSITION` ("Cancel the allocation
    instead");
  - one active notice per stay (partial unique index): a second → `NOTICE_EXISTS` (409); a
    retry with the same key returns the first (`existing: true`);
  - `submitted_at` is the clock's now (never client input); `computed_exit_date` = the
    submission date in the property's time zone + `notice_days` as it is at that moment;
  - an intended exit date before the computed one is accepted. The form says "Leaving before
    <computed date> may be charged for the shortfall";
  - the *original* (`original jsonb`): submitted at, submitted by user and role, intended exit
    date, notice days, computed exit date, the property's time zone, the reason. It is written
    once; a database trigger refuses any later change to it and to `submitted_at`,
    `computed_exit_date`, `intended_exit_date` and `reason`;
  - the resident's status becomes `notice`;
  - audit `notice.submitted` (actor and role: the resident, or the staff member).
- **Withdraw** (`withdrawNotice`, `checkout.manage`: noticeId, reason (required, ≤ 500)):
  - only an active notice before physical exit; otherwise `INVALID_TRANSITION`;
  - sets `withdrawn` with who, when and why; the original is untouched;
  - a draft or returned settlement of the stay is cancelled in the same transaction; a
    submitted one (pending, disputed) → `INVALID_TRANSITION` ("Ask the office to return the
    settlement first");
  - the resident's status returns to `active`;
  - audit `notice.withdrawn` (one row; the cancelled settlement id in `after`).
- **No edit.** A notice is never edited. To change dates, withdraw and submit again; the new
  notice has a new timestamp (see Decisions D3).
- **Transfer guard.** `transferResident` of a stay with an active notice → `INVALID_TRANSITION`
  ("This resident has given notice. Withdraw it before a transfer.") (shared change in
  `src/server/allocation/transfer.ts`).

### F10.3 Physical exit
- **Confirm** (`confirmExit` ✱, `checkout.manage` staff only: stayId, `exitDate?` (default today
  in the property's time zone), `keysReturned` (boolean), `note?` (≤ 500), `idempotencyKey`):
  - the stay must be checked in and active, else `INVALID_TRANSITION`;
  - the stay must have an active notice, else `NOTICE_REQUIRED` (409, "Record the resident's
    notice first"; staff can submit one on their behalf in the same screen);
  - `exitDate` after today → `VALIDATION_FAILED`; before today needs `stay.backdate` (owner,
    admin) → `BACKDATE_NOT_ALLOWED` (403), as at check-in; on or before the stay's start →
    `VALIDATION_FAILED`;
  - it does **not** wait for the settlement (doc 03's `SETTLEMENT_PENDING` is dropped, D5);
  - in one transaction: the stay's period ends at the exit date (`[start, exitDate)`, the exit
    day is not billed), status `ended`, `exited_at`, `exited_by`, `keys_returned`; the notice
    becomes `completed`; the resident becomes `checked_out`; the bed's condition becomes
    `cleaning` when it was `ready` (a `maintenance` or `blocked` bed keeps its condition); then
    the final billing below;
  - a retry with the same key returns the first result; a second exit with another key →
    `INVALID_TRANSITION`;
  - audit `stay.exited` (one row; credits and the final invoice write their own billing audit
    rows, as billing's actions do).
- **Final billing** (`finalizeEndedStay(tx, stayId, actor, { now })`, new in
  `src/server/billing/final.ts`, called inside the exit transaction):
  - credits: `reconcileEndedStay` credits every day billed at or after the exit date
    (`stay_credit` adjustments, A82);
  - the last days: if the stay's coverage ends before the exit date, the engine bills the
    resident in the stay's property up to the exit date: on the cycle invoice of the billing
    period that contains the day before the exit, or, when that period's cycle invoice already
    exists, on the next period's (the catch-up a run would do). It is issued now, due today.
    A deposit never invoiced during the stay is not invoiced at the exit (review-round-1
    AC17). A later cycle run finds nothing more to bill for the ended stay;
  - lock order: resident, bed, stay, notice, then billing's invoices and number sequence.
- **Release.** The board shows the bed as Cleaning; it is not allocatable until a member with
  `inventory.condition` marks it ready (feature 2). Then it can be held or assigned from the
  exit date.

### F10.2 Inspection, deductions and the settlement draft
- **Prepare** (`prepareSettlement`, `checkout.manage` staff: stayId, inspection, deductions,
  `disputeResponse?`):
  - the stay needs an active or completed notice; a withdrawn-only stay → `INVALID_TRANSITION`;
  - it may be prepared before or after the exit; it creates the stay's settlement (`draft`) or
    replaces the draft's inspection and deductions (one live settlement per stay:
    `UNIQUE(stay_id) WHERE status <> 'cancelled'`);
  - allowed in `draft`, `returned` and `disputed`; `pending_approval`, `approved`, `closed` or
    `refunded` → `INVALID_TRANSITION`. A disputed settlement needs `disputeResponse` (1–1,000
    characters), shown to the resident;
  - **inspection:** 0–30 checklist items (area 1–60 characters, condition `ok` / `damaged` /
    `missing` / `dirty`, note ≤ 300) and notes ≤ 2,000; `inspected_by` and `inspected_at` are
    the caller and now;
  - **deductions:** 0–20 items, each `category` (`damage`, `missing_item`, `cleaning`,
    `notice_shortfall`, `unpaid_charges_other`), description (1–120), amount (paise > 0, ≤ 10^12),
    `evidenceDocumentId?` (an uploaded evidence file of this settlement);
  - Σ deductions > the live deposit held → `DEDUCTIONS_EXCEED_DEPOSIT` (409);
  - the result is `draft`; audit `settlement.prepared` (deduction count and total in `after`).
- **Notice shortfall suggestion** **[added]**: when the exit date (or, before exit, the
  intended exit date) is before the computed exit date, the form suggests a `notice_shortfall`
  deduction of `round_half_up(monthly_rate × shortfall_days / days_in_monthly_period)`, with
  billing's proration rule over the monthly period that contains the exit date. Staff may change
  or drop it; nothing is deducted automatically (PRD FR-27 "no automatic deductions without
  approval").
- **Evidence** (`requestSettlementEvidenceUpload`, `confirmSettlementEvidenceUpload`,
  `checkout.manage` staff):
  - settlement in `draft`, `returned` or `disputed`; JPEG, PNG, WebP or PDF; `MAX_UPLOAD_BYTES`;
    magic-number check on confirm; at most 20 files per settlement (`TOO_MANY_FILES`, 409);
  - documents with `owner_type = 'settlement'`, `kind = 'evidence'` (the documents owner check
    gains `settlement`); confirm is idempotent; audit `settlement.evidence_added`;
  - served by `GET /api/settlement-evidence/:documentId?org=<slug>` → 302 to a 60 s presigned
    attachment, after `authorize(checkout.view)` on the settlement. A resident sees evidence
    only once the settlement is submitted. Every refusal is the same 404 (signed out, no `org`,
    another organisation, outside scope, maintenance, another resident, a draft for the
    resident, a support operator, a pending upload, an unknown id).
- **Live figures** (read, shown on every non-final settlement):
  - `H` deposit held = −Σ `deposit_liability` of the resident; `D` dues = Σ `receivable`;
  - `Q` = Σ deductions; `O` dues offset = min(max(D, 0), H − Q);
  - `C` credit due = max(−D, 0); `R` refundable = H − Q − O + C (≥ 0 by construction);
  - `U` dues still owed after the settlement = max(D, 0) − O (shown, not collected here);
  - the PRD example: H = 10,000, Q = 2,000, D = 0 → R = 8,000.

### Approval (maker-checker, ADR-006, A6)
- **Submit** (`submitSettlement`, doc 03's `submitForApproval`; `checkout.manage` staff:
  settlementId, note?):
  - from `draft` or `returned` only, else `INVALID_TRANSITION`;
  - the stay must have exited → `EXIT_NOT_CONFIRMED` (409) (D4);
  - an inspection must be recorded (`VALIDATION_FAILED`, field `inspection`);
  - Σ deductions ≤ the live H, else `DEDUCTIONS_EXCEED_DEPOSIT`;
  - status `pending_approval`, `submitted_by`, `submitted_role`, `submitted_at`; the deductions
    are frozen (the trigger refuses changes to deductions of a non-draft settlement);
  - one in-app notification to the resident ("Your move-out settlement is ready to review",
    link `/portal/checkout`, kind `checkout_update`, dedup `settlement:<id>:submitted:<n>`);
  - audit `settlement.submitted`.
- **Dispute** (`disputeSettlement`, resident ◐ own only: settlementId, reason 1–1,000):
  - only `pending_approval`, else `INVALID_TRANSITION`; staff → `FORBIDDEN`;
  - status `disputed` with the reason and time; approval is blocked until staff prepare it
    again with a `disputeResponse` and resubmit ("disputed deductions are not silently
    finalised", PRD §9 checkout journey);
  - audit `settlement.disputed`.
- **Return** (`returnSettlement`, `settlement.approve`: settlementId, reason 1–500): from
  `pending_approval` or `disputed` → `returned` (editable again); audit `settlement.returned`.
- **Approve** (`approveSettlement`, `settlement.approve`: settlementId,
  `expectedRefundablePaise`, note?):
  - only `pending_approval` (`disputed` and the rest → `INVALID_TRANSITION`);
  - under lock (resident row, then the settlement) it recomputes H, D, Q, O, C, R;
  - R differs from `expectedRefundablePaise` (dues or deposit changed since the page loaded) →
    `SETTLEMENT_CHANGED` (409, "The figures changed. Check them and approve again.") with
    nothing written;
  - Q > H → `DEDUCTIONS_EXCEED_DEPOSIT`;
  - R ≥ `APPROVAL_THRESHOLD_PAISE` and the approver is the submitter →
    `SELF_APPROVAL_NOT_ALLOWED` (403). Below it the submitter may approve (only an owner holds
    both permissions);
  - it stores H, Q, O, C, R and U on the settlement (they never change again), `approved_by`,
    `approved_at`;
  - it posts **one** ledger transaction, type `settlement` (zero entries dropped; none at all
    when Q = O = 0): `deposit_liability +Q / revenue_deductions −Q` and
    `deposit_liability +O / receivable −O` (doc 04 §4.2.6);
  - status `approved`, or `closed` when R = 0 (nothing to refund);
  - notifies the resident ("Your move-out settlement was approved", dedup
    `settlement:<id>:approved`);
  - audit `settlement.approved` (figures in `after`).

### Refund (F10 AC)
- **Record** (`recordRefund` ✱, `settlement.refund`: settlementId, amountPaise, method
  (`cash` / `bank_transfer` / `upi`), reference (required except for cash, ≤ 100), `paidOn`
  (≤ today), `idempotencyKey`):
  - the settlement must be `approved`, else `NOT_APPROVED` (409; `closed` says "Nothing to
    refund");
  - a refund already recorded → `ALREADY_REFUNDED` (409), held by `UNIQUE(settlement_id)` on
    `refunds`; a retry with the same key returns the first refund (`existing: true`);
  - amount > R → `REFUND_EXCEEDS_BALANCE` (409); amount < R → `VALIDATION_FAILED` ("Record the
    full refundable balance") (D7);
  - one ledger transaction, type `refund`: `deposit_liability +(H − Q − O)`, `receivable +C`,
    `cash_clearing −R`; before commit the resident's `deposit_liability` balance must be ≤ 0
    (doc 04 invariant 5), else the transaction fails;
  - status `refunded`; notifies the resident ("Your refund was recorded", dedup
    `settlement:<id>:refunded`);
  - audit `refund.recorded`.

### Screens (design system: `PageHeader`, `StatTile`, `EmptyState`, `tableClasses`, `ui/*`)
- **Checkout** (`/o/[orgSlug]/checkout`, nav section "Checkout", `checkout.view`):
  - tiles: active notices, exits due in the next 7 days (intended or computed exit date),
    settlements waiting for approval, refunds to record;
  - tabs: Notices (property, status, resident search) and Settlements (property, status), 20 per
    page, stable order; empty states that say what to do next.
- **Stay checkout** (`/o/[orgSlug]/checkout/[stayId]`): the notice (original shown as recorded,
  with withdraw), "Confirm exit" (date, keys returned), the inspection and deduction form with
  the shortfall suggestion and evidence uploads, the live figures, the dispute and the response,
  and the actions each role holds (submit, return, approve with the threshold note, record
  refund). Every retryable form carries an idempotency key.
- **Resident page:** a "Checkout" panel: the notice status and computed exit date, "Record
  notice" (staff, reason required), a link to the stay checkout page.
- **Portal** (`/portal/checkout`, linked as "Moving out" from Profile; the portal keeps five
  tabs, resident-portal AC14, coordinator decision 2026-12-07):
  - a checked-in resident without a notice: the policy ("<n> days' notice"), the computed exit
    date if submitted today, an optional intended date and reason, "Give notice";
  - with a notice: submitted at, computed and intended exit dates, "Withdraw" (own notices);
  - once submitted: the settlement figures, the deductions with evidence links, the status;
    "Dispute" with a reason while it waits for approval; the staff response; the refund
    (amount, method, date) when recorded.
- Money in rupees on screen, paise on the wire, `formatPaise`; errors next to their field;
  buttons disabled while pending; 320 px and keyboard paths.

### Audit (one row per write, in its transaction)
New `AUDIT_ACTIONS`: `notice.submitted`, `notice.withdrawn`, `stay.exited`,
`settlement.prepared`, `settlement.evidence_added`, `settlement.submitted`,
`settlement.disputed`, `settlement.returned`, `settlement.approved`, `refund.recorded`.
Final billing writes billing's own `invoice.issued` / `invoice.credited` rows with the exiting
member as actor.

### Errors (deltas against doc 03 §3.3/§3.6)
- **New (409):** `NOTICE_EXISTS`, `NOTICE_REQUIRED`, `EXIT_NOT_CONFIRMED`,
  `DEDUCTIONS_EXCEED_DEPOSIT`, `SETTLEMENT_CHANGED`, `REFUND_EXCEEDS_BALANCE`,
  `ALREADY_REFUNDED`, `NOT_APPROVED`, `TOO_MANY_FILES`.
- **Reused:** `SELF_APPROVAL_NOT_ALLOWED` (403), `BACKDATE_NOT_ALLOWED` (403),
  `INVALID_TRANSITION`, `VALIDATION_FAILED`, `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`,
  `UPLOAD_MISSING`, `UPLOAD_MISMATCH`, `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`.
- **Dropped:** `SETTLEMENT_PENDING` (exit never waits for the settlement, D5).
- **Changed actions:** `submitNotice` ✱ and `confirmExit` ✱ take idempotency keys;
  `withdrawNotice` requires a reason; `submitForApproval` is named `submitSettlement`;
  `approveSettlement` takes `expectedRefundablePaise`; `recordRefund` takes `paidOn`.
- **New actions:** `returnSettlement`, `requestSettlementEvidenceUpload`,
  `confirmSettlementEvidenceUpload`; route `GET /api/settlement-evidence/:documentId`.

### Data (doc 04 §4.2.7 deltas; tables in `src/server/db/schema.ts`, RLS forced)
- `notices`: + `org_id`, `property_id`, `submitted_role`, `reason`, `withdrawn_at/by/reason`,
  `completed_at`, `idempotency_key` (`UNIQUE(org_id, idempotency_key)`); one active per stay;
  immutability trigger on the original columns.
- `stays`: + `exited_at`, `exited_by`, `keys_returned`, `exit_idempotency_key`
  (`UNIQUE(org_id, exit_idempotency_key)`) (one migration on feature 4's table).
- `settlements`: + `org_id`, `property_id`, `resident_id`, `inspection_items jsonb`,
  `inspection_notes`, statuses `draft / pending_approval / disputed / returned / approved /
  closed / refunded / cancelled`, `submitted_by/role/at`, `dispute_reason/at`,
  `dispute_response`, `return_reason`, `credit_due_paise`, `remaining_dues_paise`; figures null
  until approval; a trigger allows only forward status changes and refuses changes to stored
  figures and approval fields once set.
- `settlement_deductions`: + `org_id`, `category`, `position`; insert/delete only while the
  parent is `draft`, `returned` or `disputed` (trigger); `CHECK(amount_paise > 0)`.
- `refunds`: + `org_id`, `paid_on`, `idempotency_key` (`UNIQUE(org_id, idempotency_key)`),
  `ledger_transaction_id`; `UNIQUE(settlement_id)`; no UPDATE or DELETE.
- `documents.owner_type` check gains `settlement`; `notifications.kind` gains
  `checkout_update` (essential, in-app only).

## Acceptance criteria
- AC1: (F10.1, tracer) A resident with a checked-in stay in a property with `notice_days` 30
  submits notice through the portal action at 2027-01-10 10:00 IST (fake clock):
  - one `notices` row with `submitted_at` from the clock, `computed_exit_date` 2027-02-09, the
    original snapshot (notice days, time zone, submitter and role), status `active`;
  - the resident's status is `notice`; one `notice.submitted` audit row with the resident as
    actor;
  - the staff Checkout list and the resident page panel show it with the computed exit date;
  - a retry with the same key returns the same notice (`existing: true`) and writes nothing; a
    new key → `NOTICE_EXISTS`;
  - with the clock at 23:30 UTC on 2027-01-09 (05:00 IST on 10 Jan) the computed date is still
    2027-02-09 (property time zone).
- AC2: (F10.1 rules)
  - Notice on a hold, an expected arrival or an ended stay → `INVALID_TRANSITION`;
  - an intended exit date before today → `VALIDATION_FAILED`; one before the computed date is
    accepted;
  - staff submitting without a reason → `VALIDATION_FAILED`; with one, the actor is the staff
    member and `submitted_role` their role;
  - `notice_days` 0 gives a computed exit date of today.
- AC3: (F10.3 "original notice preserved", database) As `app_rw` inside `withTenant`, bypassing
  services: updating `original`, `submitted_at`, `computed_exit_date`, `intended_exit_date` or
  `reason` of a notice fails; deleting a notice fails; inserting a second active notice for one
  stay fails with a unique violation.
- AC4: (withdraw)
  - Withdrawing with a reason sets `withdrawn`, keeps the original unchanged, returns the
    resident to `active`, cancels a draft settlement of the stay, and writes one
    `notice.withdrawn` row;
  - after exit, withdrawn twice, or with a submitted settlement → `INVALID_TRANSITION`;
  - a resident withdrawing a notice staff recorded → `FORBIDDEN`;
  - a new notice after a withdrawal gets a new timestamp and computed date;
  - `transferResident` on a stay with an active notice → `INVALID_TRANSITION`, nothing changed.
- AC5: (F10.3 physical exit, tracer for exit) A resident checked in on 2027-01-01 at 9,000 a
  month, billed for January by the 1 Jan run, with a notice, exits on 2027-01-21 (exit
  confirmed that day, `keysReturned` true):
  - the stay's period is `[2027-01-01, 2027-01-21)`, status `ended`; the notice `completed`;
    the resident `checked_out`; the bed's condition `cleaning`; one `stay.exited` row;
  - a `stay_credit` adjustment of −3,193.55 (`319355`, 11 of 31 days) against the January
    invoice with its `invoice.credited` row;
  - the board shows the bed as Cleaning; `holdBed` on it → `BED_NOT_SELLABLE`; after
    `setBedCondition(ready)` a hold starting 2027-01-21 succeeds;
  - a retry with the same key returns the first result; another key → `INVALID_TRANSITION`.
- AC6: (final invoice) A stay checked in on 2027-01-12 and never billed exits on 2027-01-25:
  the exit issues one cycle invoice for the January period with a proration line for 12–25 Jan
  (13 of 31 days) and the chain's deposit invoice, both with `invoice.issued` rows, numbers
  without gaps and balanced ledger transactions; the 1 Feb run then issues nothing for this
  resident. When the January cycle invoice already exists (the resident transferred in on
  10 Jan within the property), the unbilled days of the new stay go on a new February-period
  cycle invoice issued at exit, and the 1 Feb run skips the resident. Σ ledger `receivable`
  equals Σ non-void invoice totals − Σ payments.
- AC7: (exit rules)
  - No active notice → `NOTICE_REQUIRED`, nothing changed;
  - an exit date after today → `VALIDATION_FAILED`; before today by a warden →
    `BACKDATE_NOT_ALLOWED`, by an admin allowed; on or before the stay start → `VALIDATION_FAILED`;
  - a `maintenance` bed keeps `maintenance` after the exit;
  - exit is allowed with no settlement and with a draft one.
- AC8: (F10.2 inspection and deductions) A warden prepares a settlement with three checklist
  items and two deductions (damage 1,500 with an evidence photo; cleaning 500):
  - one `draft` settlement with the inspection, `inspected_by` the warden, two deductions in
    order; one `settlement.prepared` row;
  - preparing again replaces the inspection and deductions (still one live settlement per
    stay, enforced by the unique index under two concurrent prepares);
  - deductions summing above the deposit held → `DEDUCTIONS_EXCEED_DEPOSIT`; more than 20
    deductions, more than 30 checklist items, an amount ≤ 0, an unknown category, or an evidence
    id of another settlement → `VALIDATION_FAILED` / `NOT_FOUND`;
  - an exit on day 20 of a 30-day notice (computed exit 10 days later) at 9,000 a month in a
    31-day month suggests a `notice_shortfall` of 2,903.23 (`290323`), which is not saved
    unless submitted in the form.
- AC9: (evidence files, ADR-011)
  - Upload request + confirm of a PNG writes a `documents` row (`owner_type settlement`,
    `kind evidence`) and `settlement.evidence_added`; a GIF → `FILE_TYPE_NOT_ALLOWED`; a file
    over `MAX_UPLOAD_BYTES` → `FILE_TOO_LARGE`; mismatched bytes → `UPLOAD_MISMATCH`; the 21st
    → `TOO_MANY_FILES`; confirming twice is a no-op;
  - `GET /api/settlement-evidence/:id?org=` → 302 to a presigned attachment for a warden in
    scope and for the settlement's resident once submitted;
  - the same 404 body for: signed out, no `org`, another organisation, a property outside the
    scope, maintenance, another resident, the resident while the settlement is a draft, a
    support operator under a grant, a pending upload, an unknown id.
- AC10: (F10 AC sample, figures) For a resident with a 10,000 deposit invoiced and paid, rent
  paid, dues 0, and deductions 1,500 + 500: the live figures are H 10,000, Q 2,000, O 0, C 0,
  R 8,000, U 0. With 3,000 of unpaid rent instead: O 3,000, R 5,000. With unpaid dues 12,000:
  O 8,000, R 0, U 4,000. With dues of −3,193.55 (a stay credit after paying January): C 3,193.55
  and R 11,193.55 (with Q 2,000). Unit tests cover the formula over random inputs: R ≥ 0, O ≤ max(D, 0),
  O ≤ H − Q, and H − Q − O + C = R.
- AC11: (submit, dispute, return)
  - Submitting a draft before the exit → `EXIT_NOT_CONFIRMED`; without an inspection →
    `VALIDATION_FAILED`; after exit → `pending_approval` with submitter and role, one
    `settlement.submitted` row and one `checkout_update` notification to the resident;
  - after submission, as `app_rw` bypassing services, inserting, updating or deleting a
    deduction fails;
  - the resident disputes with a reason → `disputed` and `settlement.disputed`; approving it →
    `INVALID_TRANSITION`; preparing it without `disputeResponse` → `VALIDATION_FAILED`; with one
    → `draft`, and resubmitting notifies again (a new dedup key);
  - a staff member calling `disputeSettlement` → `FORBIDDEN`; a resident disputing a draft or
    approved settlement → `INVALID_TRANSITION`;
  - `returnSettlement` by an accountant → `returned`, editable, `settlement.returned`.
- AC12: (maker-checker, A6, threshold 25,000)
  - The owner submits R = 8,000 and approves it themself: allowed;
  - a warden submits R = 30,000: the warden approving → `FORBIDDEN` (no permission); the owner
    who submitted another R = 30,000 → `SELF_APPROVAL_NOT_ALLOWED`; an accountant → approved;
  - approving twice → `INVALID_TRANSITION`;
  - a payment recorded after the page loaded (dues change) → `SETTLEMENT_CHANGED` with nothing
    written; approving again with the new figure succeeds;
  - approval stores H, Q, O, C, R, U and `approved_by`; as `app_rw`, changing any stored figure
    or the approver afterwards fails.
- AC13: (ledger at approval, ADR-006) Approving the AC10 sample with 3,000 unpaid rent writes
  one `settlement` ledger transaction with `deposit_liability +5,000`, `revenue_deductions
  −2,000`, `receivable −3,000` (summing to 0); the resident's dues become 0 and deposit held
  5,000; an R = 0 settlement ends `closed`; a settlement with Q = O = 0 writes no ledger
  transaction; one `settlement.approved` row and one notification.
- AC14: (refund, F10 AC "duplicate refund prevented", ADR-008)
  - Recording 8,000 by bank transfer with a reference on the AC10 sample → one `refunds` row,
    one `refund` ledger transaction (`deposit_liability +8,000`, `cash_clearing −8,000`),
    status `refunded`, one `refund.recorded` row, one notification; the resident's deposit held
    is 0;
  - with a credit due, the transaction also posts `receivable +C` and dues end at 0;
  - a retry with the same key returns the first refund (`existing: true`), nothing new;
  - a second refund with a new key → `ALREADY_REFUNDED`;
  - 8,000.01 → `REFUND_EXCEEDS_BALANCE`; 7,000 → `VALIDATION_FAILED`; a draft, pending,
    disputed or returned settlement → `NOT_APPROVED`; a closed one → `NOT_APPROVED` ("Nothing
    to refund"); a bank transfer without a reference or a future `paidOn` → `VALIDATION_FAILED`;
  - five concurrent `recordRefund` calls with different keys on separate connections leave
    exactly one refund and one refund transaction;
  - inserting a second `refunds` row for the settlement as `app_rw` fails with a unique
    violation; updating or deleting a refund fails.
- AC15: (invariants) After every scenario in AC10–AC14, a helper
  `assertSettlementInvariants(orgId)` holds: every ledger transaction sums to 0; each resident's
  `deposit_liability` balance ≤ 0; Σ `receivable` = Σ non-void invoice totals − Σ payments −
  Σ dues offsets + Σ refunded credits; each refund ≤ its settlement's R; at most one refund per
  settlement.
- AC16: (permission matrix, doc 03 §3.5) Every role × every checkout action:
  - owner, admin, warden: notice, withdraw, prepare, evidence, submit, exit; `FORBIDDEN` on
    approve, return and refund (admin, warden);
  - owner and accountant: approve, return, refund; an accountant → `FORBIDDEN` on notice,
    prepare, submit and exit;
  - maintenance → `FORBIDDEN` on every action and 403 on every `/checkout` page, no nav section;
  - a resident: own notice, own withdraw, own dispute; another resident's stay, notice or
    settlement → `NOT_FOUND`; prepare, submit, exit, approve, refund → `FORBIDDEN`;
  - `checkout.view` exists in `permissions.ts` and doc 03's matrix (the matrix test parses doc
    03), is `read`, and is in `SUPPORT_VIEW_PERMISSIONS`;
  - nothing is written on any refusal.
- AC17: (tenant isolation and scope, invariant 5) Every new action and the evidence route with
  another organisation's ids → `NOT_FOUND` and nothing changes; a warden scoped to P1 gets
  `NOT_FOUND` on P2's stays, notices and settlements and doesn't see them in lists; the new
  tables have RLS enabled and forced; the cross-tenant sweep (`SERVER_ACTIONS`, `AUDIT_CASES`)
  lists every new action and audit case.
- AC18: (audit, invariant 6) Each write above writes exactly one complete audit row (actor or
  system, role, entity, property, reason where required) in its transaction; a write that fails
  writes none.
- AC19: (read-only, F17.3) In a read-only and in a closed organisation every checkout write
  (the resident's notice and dispute included) → `ORG_READ_ONLY` with nothing changed; the
  Checkout pages, the portal page and the evidence route still work.
- AC20: (export registry, ADR-024) `notices`, `settlements`, `settlement_deductions` and
  `refunds` are classified in `src/server/settlement/export.ts` and registered;
  `tests/db/export-registry.test.ts` passes; idempotency keys are omitted with a reason; the
  purge rule for each is `retain` with its reason; an organisation export contains the four
  CSVs.
- AC21: (portal, own records) A resident's `/portal/checkout` shows only their own notice and
  settlement; figures equal the staff page's; a draft settlement is not shown; another
  resident's ids → `NOT_FOUND`; a checked-out resident can still open the page.
- AC22: (demo, ADR-017) After `pnpm db:seed-demo`, the demo organisation has one active notice,
  one exited stay with a pending settlement (two deductions, one evidence file) and one
  refunded settlement; the demo resident sees their notice in the portal; seeding twice
  changes nothing.

## Edge cases and failure modes
- **Double click / retry:** notice, exit and refund carry idempotency keys; prepare replaces
  the draft (same result); submit, approve, return and dispute twice → `INVALID_TRANSITION`.
- **Concurrency:** the live-settlement unique index, the active-notice unique index and the
  refund unique index hold under races; approval and refund lock the resident row first (the
  lock billing takes), then the settlement, so a cycle run, a payment and an approval for one
  resident serialise.
- **Lock order:** resident → bed → stay → notice → settlement → billing's invoices → the
  invoice number sequence. Feature 6 is assumed to lock the resident before invoices; if it
  doesn't, ticket 04 records the order it found in progress.md.
- **Figures move:** a payment or an invoice between page load and approval → `SETTLEMENT_CHANGED`;
  after approval, later invoices or payments are ordinary dues and credits (the stored figures
  never change).
- **No deposit:** H = 0 → deductions must be 0; a credit due is still refunded.
- **Dues larger than the deposit:** O = H − Q, R = 0 → `closed`; U is shown as still owed.
- **Deposit invoiced but unpaid:** the deposit invoice is in dues, so O absorbs it and R
  reflects only what was paid (deposit held minus its own unpaid invoice).
- **Exit before the first cycle run:** the final billing issues the cycle and deposit invoices.
- **Exit on the billing day, or after a run billed the next period:** every billed day from the
  exit on is credited; credits round per line (A82).
- **Cross-property transfer earlier in the chain:** the settlement belongs to the last stay; the
  resident's deposit liability is per resident across properties of the organisation.
- **Time zones:** exit and computed dates are property calendar dates (`propertyDate`);
  `submitted_at` is UTC. Tests use the fake clock at day boundaries.
- **Notice withdrawn after preparing:** the draft is cancelled; a new notice gets a new draft.
- **Read-only during checkout:** writes stop; a resident who left physically while the
  organisation is read-only is recorded after renewal with a backdated exit (owner, admin).
- **Another organisation's or property's ids:** `NOT_FOUND`, never `FORBIDDEN`.
- **Amounts:** paise bigint; inputs capped at 10^12.

## Non-functional
- **Speed** (doc 10 §10.1): each action is one short transaction, p95 under 300 ms; the exit's
  final billing is one resident's work (under 100 ms); the figures are two sums on
  `ledger_entries(org_id, resident_id, account, transaction_id)`; lists use
  `notices(org_id, property_id, status, computed_exit_date)` and
  `settlements(org_id, property_id, status, created_at DESC, id)`.
- **Limits:** no new env keys. `APPROVAL_THRESHOLD_PAISE` (exists), `MAX_UPLOAD_BYTES`
  (exists), `PAGE_SIZE`. Fixed limits (20 deductions, 30 checklist items, 20 evidence files)
  match billing's 20 ad-hoc lines and are constants in `src/lib/settlement.ts` (D11).
- **Integrity:** invariants 1, 5, 6 and 8 hold in Postgres where they can (unique indexes,
  immutability triggers, the ledger's zero-sum trigger) and in services under lock where they
  can't (refund ≤ R, deposit liability ≤ 0).
- **Accessibility:** 320 px, keyboard, labelled fields, errors next to their field, money
  announced with its currency, status as text not colour.
- **Logs:** refusals log code with stay, notice and settlement ids; never names, reasons or
  references.

## Decisions taken (coordinator to confirm)
| # | Question | Decision (default) | Reason |
|---|---|---|---|
| D1 | Module name | `src/server/settlement/` (notice, exit, settlement, refund, export) | Doc 09 §9.3 lists `settlement` as the module |
| D2 | Who reads checkout records? | New read permission `checkout.view` (owner, admin, warden, accountant ●; resident ◐), also for support **[added]** | `checkout.manage` is a write: a read-only organisation would lose sight of notices, and accountants (approvers) don't hold it; maintenance's `ticket.view` set the pattern |
| D3 | Can a notice be edited? | No. Withdraw and submit again; the new one has a new timestamp | F10.3 "preserve original notice"; one immutable row is simpler than an amendment history |
| D4 | When can a settlement be approved? | Only after the physical exit (`EXIT_NOT_CONFIRMED`); it may be drafted before | Final credits and invoices exist only once the stay has ended; approving earlier would post a stale dues offset. PRD's journey order is kept for inspection, changed for approval **[added]** **Confirmed by the human 2026-12-07.** |
| D5 | Does exit wait for the settlement (`SETTLEMENT_PENDING`)? | No; the code is dropped and no toggle is added | Physical exit is a fact; refusing to record it leaves the board wrong (F10.3 "physical exit controls occupancy") |
| D6 | Does exit need a notice? | Yes (`NOTICE_REQUIRED`); staff record one on the resident's behalf with a reason | Every checkout keeps one timestamped origin and audit trail |
| D7 | Partial refunds? | No. The refund equals R exactly; more → `REFUND_EXCEEDS_BALANCE`, less → `VALIDATION_FAILED` | "At most one refund per settlement" leaves no way to pay a remainder; a different amount means the deductions are wrong, so the settlement is returned and re-prepared |
| D8 | When are deductions and the dues offset posted to the ledger? | At approval (type `settlement`); the refund posts only the payout (type `refund`) | Doc 04 put all three in the refund transaction, but an R = 0 settlement has no refund and would never post its deductions **Confirmed by the human 2026-12-07.** |
| D9 | What if dues are negative (prepaid days credited after an early exit)? | Credit due C is part of R and refunded with the deposit (`receivable +C`) **[added]** | Billing in advance makes this the common case for an early exit; otherwise the money stays owed with no route back |
| D10 | Approval threshold measured on? | The refundable balance R, as doc 04's constraint says | Refund fraud is the risk maker-checker addresses (PRD FR-32 problem statement); deductions are visible and disputable by the resident |
| D11 | Limits from env? | No new keys; 20 deductions, 30 checklist items and 20 evidence files are constants | Same as billing's fixed 20 ad-hoc lines; none is an operational tuning knob |
| D12 | Notice shortfall | A suggested `notice_shortfall` deduction, never automatic **[added]** | Common PG policy; PRD FR-27 "no automatic deductions without approval" |
| D13 | Settlement invoice (doc 04 invoice kind `settlement`)? | Not issued; the settlement and its ledger transaction are the record; `settlement` stays unused in the invoice kinds | Deductions move money out of the deposit liability, not into dues, so an invoice would double count |
| D14 | Evidence files | Optional, one per deduction, JPEG/PNG/WebP/PDF, own route, resident sees them after submission **[added]** | GLOSSARY: a deduction is "itemised, evidenced"; doc 04 has `evidence_document_id`; reuses the residents upload flow |
| D15 | Dispute route | The resident disputes a pending settlement; staff must answer (`disputeResponse`) before resubmitting; approval of a disputed settlement is refused | PRD checkout journey "dispute review … disputed deductions not silently finalised" |
| D16 | Transfer of a resident under notice | Refused (`INVALID_TRANSITION`) | A notice belongs to one stay; carrying it across a transfer would split the checkout |
| D17 | Bed after exit | `cleaning` if it was `ready`; staff mark it ready with the existing condition action; no cleaning task | Matches the transfer flow (feature 4); FR-26 tasks are Phase 2 |
| D18 | Notifications | In-app only, kind `checkout_update` (essential), fixed sentences without amounts, on submit, approve and refund **[added]** | The dispute route needs the resident to know; F13.3 forbids personal data in titles |
| D19 | Purge | All four tables `retain` (financial records; immutable), free text listed as a limit like KD102 | ADR-024 keeps statutory and append-only records |
| D20 | Ids | Doc 01 register A120–A129, debt TD120–TD129 / KD120–KD129 (feature 6's planner is expected to take the A110s) | Avoid collisions with the parallel planner; the coordinator may renumber |

**ADR-028 (proposed): Deposit settlement as two ledger transactions, approved after exit**
- **Status:** Proposed (2026-12-07, checkout planner; the coordinator numbers it).
- **Derived from:** ADR-006; doc 04 §4.2.6, §4.2.7, §4.5 (checkout); doc 01 F10.3, A6; billing
  A82 (stay credits).
- **Context:** doc 04 posts deductions, the dues offset and the refund in the refund's
  transaction, and lets approval precede the exit. Two problems: a settlement with nothing to
  refund would never post its deductions, and billing in advance means the final dues (credits
  for prepaid days, the last unbilled days) exist only after the stay ends.
- **Decision:** the settlement's figures are computed live from the ledger (H = −Σ
  deposit_liability, D = Σ receivable, O = min(max(D,0), H − Q), C = max(−D,0), R = H − Q − O +
  C) until approval, which requires the physical exit, recomputes them under the resident's
  lock, refuses if they differ from what the approver saw, stores them, and posts one
  `settlement` transaction (deductions and offset). The refund posts one `refund` transaction
  (deposit liability, receivable for C, cash clearing) for exactly R, once
  (`UNIQUE(settlement_id)`). Maker-checker compares R with `APPROVAL_THRESHOLD_PAISE`.
- **Alternatives:** doc 04's single refund transaction (no posting when R = 0); approval before
  exit with a projected exit date (stale offsets); partial refunds (a remainder with no owner);
  a `settlement` invoice (double counts the deposit).
- **Consequences:** deposits leave the liability account only through deductions, offsets and
  refunds; reports read `revenue_deductions` for kept deposits (F11.3); the billing invariant
  helper must subtract dues offsets and add refunded credits.

**Register** (doc 01 §1.6, ticket 06 writes them):
- **A120**: `checkout.view` read permission (D2).
- **A121**: approval after physical exit; exit never waits for the settlement (D4, D5).
- **A122**: exit requires a notice; staff record one with a reason (D6).
- **A123**: the refund equals the refundable balance; one per settlement (D7).
- **A124**: credit due refunded with the deposit (D9).
- **A125**: notice shortfall suggestion (D12).
- **A126**: evidence files on deductions (D14).
- **A127**: dispute route and required staff response (D15).
- **A128**: checkout notifications (D18).
- **A129**: transfer refused under notice (D16).

**Debt to record (ticket 06):** TD120 no settlement statement PDF/email; TD121 no cleaning task
at exit (FR-26); TD122 no resident archive after checkout; KD120 free text in retained checkout
tables (notice reasons, inspection notes, disputes) survives purge, like KD102.

## Decisions
- ADR-028 (proposed) above; the coordinator numbers it into `docs/decisions/08-decisions.md`.
- Doc 03 and doc 04 deltas as listed above, written in ticket 06.
