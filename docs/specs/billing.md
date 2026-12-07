---
type: spec
feature: billing
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/billing/
adrs: [ADR-005, ADR-006, ADR-008, ADR-010, ADR-011, ADR-016, ADR-020, ADR-023]
requirements: [F7.1, F7.2, F7.3, F7.4, N2, N4, N5, N7, A6]
---

# Spec: Billing

## Problem and why now
Stays now carry everything an invoice needs: the billing start date, the agreed monthly rate,
the deposit and the billing cycle (allocation-and-check-in). Nothing turns them into money yet.
Operators calculate rent by hand: they prorate mid-month arrivals and transfers on a
calculator, add the food plan and take off the discount, and then correct a printed bill by
crossing it out. PRD FR-07 asks for:
- monthly, quarterly, annual and semester cycles;
- rent, fees, extras, discounts, concessions, late fees and prorations;
- PDF invoices;
- one rounding policy, effective dates and a unique invoice per cycle;
- corrections through adjustments;
- "re-running a cycle creates no duplicates; mid-month transfer and discount totals
  reconcile".

Payments (feature 6), settlement (7), reminders (11) and reports (10) all read invoices and the
ledger, so billing comes next. Billing also builds the background job runner and outbox that
ADR-010 describes. Maintenance's emergency mail (KD70), communications' dues reminders and the
organisation export all wait for it.

This is fixed when:
- an accountant runs a month for a property and every checked-in resident has exactly one
  correct invoice;
- the invoice can be downloaded as a PDF by staff and by the resident;
- a re-run or a crash adds nothing twice;
- a mistake is corrected by an adjustment that leaves the original untouched.

## Scope
- **In:**
  - the job runner and outbox (`jobs` table, runner, `POST /api/jobs/run`, in-request kick),
    designed so communications can reuse them, with maintenance's emergency mail moved onto it
    (closes KD70);
  - billing settings per property: the cycle start month;
  - billing periods for the four cycles;
  - the cycle run as a chunked, idempotent job, with a preview, progress and re-run;
  - cycle invoices (rent, proration, catch-up), deposit invoices and ad-hoc invoices;
  - charge templates and recurring stay charges (fees, extras, discounts, concessions) with
    effective dates;
  - gap-free invoice numbers;
  - the invoice snapshot and immutability, enforced in the database;
  - manual adjustments and voids with maker-checker;
  - automatic credits for days billed after a stay ended (transfer);
  - late fees as a job;
  - the amount-due seam that payments will extend;
  - the ledger core: `ledger_transactions` and `ledger_entries`, append-only and summing to
    zero. Doc 04 §4.5 posts `receivable` when an invoice is issued, so billing writes these rows;
  - invoice PDF (private, presigned);
  - the staff Billing section, the resident page's Billing panel and the portal's Invoices;
  - the permission matrix, isolation, audit and the demo seed.
- **Out (explicitly):**
  - payments, allocations of payments to invoices, receipts, the ledger view and
    reconciliation (feature 6). Until feature 6, an invoice's amount due is its total plus its
    adjustments, and its status stays `issued` or `void`.
  - invoice notifications (in-app or email) and dues reminders. They belong to communications
    part 2 on this outbox. Billing sends no mail of its own.
  - deposit settlement and checkout credits at exit (feature 7). It calls the seam
    `reconcileEndedStay` described below.
  - starting runs automatically each month: a person starts each run (TD80). Percentage
    discounts, taxes/GST and multi-currency are also out.
  - a property-wide charge applied to every resident at once (TD81). Charges are per stay; the
    rate card covers property-wide rent.
  - provisioning EventBridge Scheduler and the Lambda (a coordinator infrastructure step, see
    ADR-023).
  - the daily tidy-up of expired holds (TD60 stays open).
  - Playwright tests (standing rule).

## Behaviour (what, not how)
**Words (GLOSSARY, with this feature's additions):**
- A *billing period* runs from one billing day to the next for the stay's cycle.
- A *cycle run* generates the cycle invoices of one property for one period start.
- *Coverage* of a stay is the end of the days its rent has been billed for.
- The *amount due* of an invoice is its total, plus its non-void adjustments, minus payments
  (feature 6).
- An *adjustment* is a new invoice of kind `adjustment` linked to the invoice it corrects.
- A *correction* is a request to adjust or void, which may wait for approval.

**Permissions** (doc 03 §3.5, unchanged; no new permission):

| Permission | Who (●) | What it allows here |
|---|---|---|
| `billing.configure` | owner, admin, accountant | Settings, templates, stay charges |
| `billing.run` | owner, admin, accountant | Preview, start, re-run |
| `billing.invoice` | owner, admin, accountant | Ad-hoc invoices |
| `billing.adjust` | owner, accountant | Adjust, void, approve, reject |
| `ledger.view` | owner, admin, accountant; resident ◐ own | Every read: lists, detail, PDF |

- Warden and maintenance hold none of them: the Billing section is hidden for them and returns
  403.
- All write permissions are classified `write` in `PERMISSION_KIND` already, so a read-only
  organisation gets `ORG_READ_ONLY` on every billing write. Reads keep working.
- Property scope applies everywhere: an invoice, run, template or stay charge of a property
  outside the caller's scope is `NOT_FOUND`.

### Jobs and outbox (ADR-010, ADR-023)
- **Tenant rows.** A *job* is a tenant row (`org_id`, RLS forced): type, payload (ids only),
  `dedup_key`, status, attempts, `run_after` and lease.
- **Enqueue.** `enqueue(tx, job)` writes the job in the caller's `withTenant` transaction. It
  commits or rolls back with the business change: this is the outbox, invariant 9. A second
  enqueue with the same `dedup_key` in the organisation is a no-op that returns the first job.
- **Run.** `runJobs({ budgetMs, only? })` runs within a time budget:
  - it walks organisations from the global `organizations` table;
  - in each organisation's `withTenant` it claims due jobs with `FOR UPDATE SKIP LOCKED` and a
    lease;
  - it runs the type's registered handler and records the outcome.
- **Outcomes.**
  - Success → `succeeded`.
  - A handler that reports "more to do" (a chunked job) → queued again at once, without
    counting an attempt.
  - A failure → queued again with backoff (`min(2^attempts, 60)` minutes), then `dead` after
    `JOB_MAX_ATTEMPTS`, with a `last_error` that holds no personal data.
- **Lease.** An expired lease (`2 × JOB_BATCH_SECONDS`) makes a `running` job claimable again,
  so a crashed runner loses nothing. Handlers are idempotent.
- **Route `POST /api/jobs/run`.**
  - `Authorization: Bearer <JOB_RUNNER_SECRET>`, compared in constant time.
  - It works for at most `JOB_BATCH_SECONDS` and answers 200 `{processed, remaining}`.
  - A missing or wrong secret → 401 with no work done. With no secret configured (development,
    test) the route is 404. Any other method → 405.
- **Kick.** After commit, an action that enqueued work runs those jobs in the same request for
  at most `JOB_KICK_SECONDS`. Correctness never depends on the kick or on the scheduler: a job
  left over is finished by the next kick or runner call.
- **Locally.** `pnpm jobs:run` calls the runner once, and `--loop` repeats it every 5 s.
- **Emergency mail (KD70).** `routeEmergency` writes one `maintenance.emergency_mail` job per
  recipient (dedup `emergency:<ticketId>:<userId>`) in the ticket's transaction, in place of
  the after-commit `sendMail`. The handler renders and sends the mail. A failed send is
  retried; a rolled-back ticket sends nothing. Delivery is at least once (ADR-023).

### F7.1 Billing cycles and periods
- **Cycles.** A stay's cycle is its snapshot (`monthly`, `quarterly`, `semester`, `annual`;
  allocation).
- **Monthly periods** run from the property's `billing_day` (1–28, feature 2) in one month to
  the same day in the next.
- **Longer periods.** Quarterly, semester and annual periods start at the billing day of the
  months counted from the property's *cycle start month*, in steps of 3, 6 or 12 months.
  - The cycle start month is 1–12, default January **[added]**.
  - January gives quarters Jan/Apr/Jul/Oct, semesters Jan–Jun and Jul–Dec, and the calendar
    year.
- **Billing settings** (`setBillingSettings`, `billing.configure`: propertyId,
  cycleStartMonth):
  - the settings page shows the cycle start month with the property's billing day, grace
    days and late fee (read-only, linked to the property settings);
  - a change applies to runs started after it;
  - audit `billing_settings.updated`.
- **Rent for a period** is the monthly rate × 1, 3, 6 or 12.

### F7.4 Rounding and proration
- **Money** is integer paise everywhere (ADR-006).
- **Proration.** Rent for part of a period is a *proration* line:
  `round_half_up(period_rent × days_billed / days_in_period)`. Days are calendar days in the
  property's time zone, `[from, to)`.
- **Rounding rule:**
  - computed exactly in integers as `floor((2·a·d + D) / (2·D))`;
  - each line rounds once;
  - an invoice's total is the sum of its lines;
  - a negative line is the rounded positive amount, negated.
- **Examples** (Jan 2027 has 31 days):
  - 9,000.00/month for 15 days = 4,354.84 (`435484`);
  - 16 days = 4,645.16 (`464516`); the two sum to exactly 9,000.00;
  - 1,000.01/month for 15 of 30 days = 500.01 (half up);
  - 8,000.00/month on a quarterly cycle (24,000.00 per quarter) for 50 of 90 days =
    13,333.33.

### Cycle run (F7.1, F7.3)
- **Preview** (`previewCycleRun`, `billing.run`: propertyId, periodStart):
  - computes, without writing, how many residents would get a cycle invoice, how many deposit
    invoices, and the total;
  - lists the first `PAGE_SIZE` residents with their amounts;
  - it is the confirm step of "Start run".
- **Start** (`startCycleRun`, `billing.run`: propertyId, periodStart):
  - `periodStart` must be a billing-day date of the property and at most the next period
    start after today (property time zone); otherwise `VALIDATION_FAILED`. Past periods are
    allowed.
  - An archived property → `INVALID_TRANSITION`.
  - Creates the cycle run (one per property and period start, `UNIQUE(property_id,
    period_start)`) and enqueues its job. Audit `cycle_run.started`.
  - A run that is queued or running is returned as it is (`existing: true`; no `RUN_EXISTS`
    error, doc 03 delta).
  - A completed or failed run is started again as a new *pass*. A pass bills only what is
    still missing (new arrivals, a failed chunk). This is the PRD's "re-run".
- **The job** (`billing.cycle_run`):
  - It locks the run and processes residents in id order after a cursor, `BILLING_CHUNK_SIZE`
    per transaction, until done or out of budget.
  - It updates the progress: residents examined, invoices issued, credits issued and the total.
  - The run ends `completed`. It ends `failed` after `JOB_MAX_ATTEMPTS`, or at once with
    `ORG_READ_ONLY` when the organisation turns read-only. Starting it again resumes it.
- **Which stays are billed.**
  - Checked-in stays (`billing_start` set) in the property, active or ended.
  - Never holds, expected arrivals or cancelled stays, and never stays of another property.
- **Each stay is billed up to its target:**
  - the target is the end of the stay's own cycle period that contains `periodStart`, or the
    stay's end if earlier;
  - billing starts at its coverage (or `billing_start` when nothing is billed yet);
  - the range is split at the stay's period boundaries; a full period is a `rent` line, a
    partial one a `proration` line;
  - each line carries the stay, `period_from` and `period_to`.
- **What this gives:**
  - a mid-period arrival is billed from the arrival date;
  - a stay missed by an earlier run catches up;
  - a quarterly stay is billed once per quarter and skipped in the months inside it.
- **One invoice per resident.** A resident's billable lines in the property for the run go on
  **one cycle invoice**, keyed `(org, property, resident, period_start)` **[added]**.
  - If that key already holds a non-void invoice, the resident is skipped.
  - A resident with nothing to bill gets no invoice.
  - The invoice's `due_date` is the later of `periodStart` and the issue date. Its issue date
    is today in the property's time zone.
- **Deposit invoice** **[added]**:
  - the first time a stay is billed, a `deposit` invoice for its deposit (if > 0) is issued
    next to the cycle invoice;
  - only for a stay that starts a chain (no `previous_stay_id`): a transfer carries the
    deposit;
  - at most one non-void deposit invoice per stay.
- **Numbers.** `INV-000001`, … per organisation, gap-free across every kind, from
  `invoice_sequences`.
- **Snapshot** (P34). Each invoice stores everything its PDF shows: organisation, property
  (name, address), resident (name, phone masked to the last 4 digits), bed, lines, period,
  dates, the late-fee policy (amount, grace days, the date it applies from), and the
  adjusted invoice for an adjustment.
- **Ledger.** Each issued invoice writes one ledger transaction that sums to zero
  (ADR-006, doc 04 §4.2.6):
  - `receivable` +total;
  - `revenue_rent` − (rent + proration − discounts − concessions);
  - `revenue_fees` − (fees + extras + late fees);
  - `deposit_liability` −deposit.
- **Audit.** Each invoice writes one `invoice.issued` row. The actor is the user who started
  the run, with their role.

### F7.2 Charges
- **Charge templates** (`upsertChargeTemplate`, `archiveChargeTemplate`, `billing.configure`):
  - fields: propertyId, name (unique per property among active templates), kind (`fee`,
    `extra`, `discount`, `concession`) and monthly amount (paise > 0);
  - an archived template can't be attached any more; charges already attached keep running;
  - audit `charge_template.saved` / `charge_template.archived`.
- **Stay charges** (`addStayCharge` ✱, `endStayCharge`, `billing.configure`):
  - `addStayCharge` takes stayId, templateId *or* (kind, description, monthly amount),
    effectiveFrom and effectiveTo?, plus an idempotency key. It attaches a recurring monthly
    charge to a checked-in or expected stay.
  - `endStayCharge` takes stayChargeId and effectiveTo. It ends a charge; a charge is never
    deleted.
  - Validation:
    - amount > 0;
    - `effectiveFrom` ≥ the stay's start;
    - `effectiveTo` > `effectiveFrom`;
    - a stay that ended, was cancelled or is a hold → `INVALID_TRANSITION`.
  - Audit `stay_charge.added` / `stay_charge.ended`.
  - A dated rent change without a move is a recurring `extra` or `discount` (closes TD61).
- **How charges are billed:**
  - they are prorated exactly like rent, over the same ranges, clipped to their effective
    dates;
  - fees and extras are positive lines; discounts and concessions are negative lines;
  - a charge attached to a stay also applies to the stays that continue it by transfer (the
    `previous_stay_id` chain);
  - a charge dated before the stay's coverage applies only from the coverage: issued periods
    change only by adjustment, and the form says so.
- **Discount cap.** Discounts and concessions on one invoice can't exceed its rent, proration,
  fee and extra lines. The excess is cut from the last negative lines (in creation order). Such
  a line says "capped", so the total is never negative.
- **Ad-hoc invoice** (`issueAdhocInvoice` ✱, `billing.invoice`):
  - input: residentId, propertyId (where the resident has or had a checked-in stay), dueDate
    (≥ today), 1–20 lines (kind fee/extra/discount/concession, description 1–120 characters,
    amount paise > 0, optional templateId), and an idempotency key;
  - the total must be ≥ 0 (`VALIDATION_FAILED`);
  - it is issued at once, with a number, snapshot, ledger transaction and audit
    `invoice.issued`;
  - no late fee.

### F7.4 Corrections: adjustments and voids
- **Adjustment** (`createAdjustment` ✱, `billing.adjust`):
  - input: invoiceId, lineKind (`rent`, `fee`, `extra`), amountPaise (± and non-zero),
    reason (required, ≤ 500 characters) and an idempotency key;
  - only an issued, non-void `cycle` or `adhoc` invoice can be adjusted; any other →
    `INVALID_TRANSITION`;
  - the adjusted total (total + non-void adjustments + this one) must stay ≥ 0, else
    `ADJUSTMENT_EXCEEDS_TOTAL` **[added]**;
  - below `APPROVAL_THRESHOLD_PAISE` (by absolute amount) it is applied at once: a new
    `adjustment` invoice is issued, linked to the original, with one line, its own number,
    snapshot and ledger transaction. Audit `invoice.adjusted`;
  - at or above the threshold it becomes a pending correction (audit `correction.requested`).
    The action answers `{ status: "pending_approval" }`. Doc 03's `NEEDS_APPROVAL` becomes this
    result, not an error;
  - the original invoice never changes.
- **Void** (`voidInvoice`, `billing.adjust`: invoiceId, reason):
  - possible for an issued invoice of any kind;
  - an invoice with non-void adjustments → `HAS_ADJUSTMENTS` **[added]** (void those first);
  - with payments → `HAS_PAYMENTS` (checked through the seam; always false until feature 6);
  - already void → `INVALID_TRANSITION`;
  - the same threshold rule as adjustments, by the invoice's total;
  - voiding:
    - sets the status to `void` with who, when and why;
    - writes a ledger transaction that reverses the invoice's own (`reverses_transaction_id`,
      at most once);
    - frees the cycle key, so the next pass of the run issues a fresh invoice with a new
      number;
  - audit `invoice.voided`.
- **Approval** (`approveCorrection` / `rejectCorrection`, `billing.adjust`: correctionId,
  note? / reason):
  - the requester can't approve their own correction (`SELF_APPROVAL_NOT_ALLOWED`, 403);
  - approval re-checks every rule under lock, then applies the correction;
  - a correction that is no longer pending → `INVALID_TRANSITION`;
  - audit `correction.approved` / `correction.rejected`;
  - the Approvals page lists pending corrections (amount, invoice, requester, reason, age).
- **Credits for an ended stay** **[added]**:
  - when a run meets a stay whose coverage runs past its end (a transfer ended it mid-period
    after it was billed), it issues a system adjustment, `adjustment_reason = stay_credit`;
  - one adjustment per invoice that billed the days after the end;
  - each line mirrors a billed line of that stay over the credited days, pro rata:
    `−round_half_up(line × overlap_days / line_days)`;
  - no approval; audit `invoice.credited`;
  - the stay's coverage becomes its end, so the credit happens once;
  - `reconcileEndedStay(tx, stayId)` does the same for one stay. Feature 7 calls it at exit.
- **Late fee** (job `billing.late_fee`):
  - when a cycle invoice is issued and its policy snapshot has a late fee > 0, a job is
    enqueued (dedup `late_fee:<invoiceId>`) for the start of `due_date + grace_days + 1` in
    the property's time zone;
  - when it runs, it issues one `adjustment` invoice (`adjustment_reason = late_fee`, line kind
    `late_fee`, the snapshot amount) if the invoice is not void and its amount due is > 0.
    Audit `invoice.late_fee_added`, system actor;
  - the database allows at most one non-void late-fee adjustment per invoice, so it is once
    per invoice;
  - a read-only organisation defers it by one day; a closed one drops it.
- **Amount due** (`amountDue(tx, invoiceIds)`) is the one read of what an invoice still asks
  for: total + Σ non-void adjustments − Σ payment allocations. Allocations are always 0 until
  feature 6, which changes only this function and the invoice status.

### F7.3 PDF
- **Route** `GET /api/invoices/:invoiceId/pdf?org=<slug>`:
  - `getCtx` (staff) or the portal context (resident), then `authorize(ledger.view)` on the
    invoice's property (◐ own for a resident);
  - 302 to a 60 s presigned URL, served as an attachment `INV-000123.pdf`, `application/pdf`,
    nosniff.
- **Rendering:**
  - the first download renders the PDF from the snapshot (`@react-pdf/renderer`, ADR-016) and
    stores it privately at a key derived from the invoice id, through a new
    `FileStorage.putObject`;
  - later downloads reuse it;
  - a void invoice gets its own PDF marked VOID (key derived from its void correction);
  - two first downloads at once store one object.
- **Every refusal is the same 404:** signed out, no `org`, another organisation, a property
  outside the scope, a role without `ledger.view`, another resident's invoice, an unknown id.
- **Not audited:** a download is a read of a non-identity document.
- **Content.** The PDF shows the snapshot only: number, kind, dates, period, lines with their
  periods, total, the late-fee note, and for an adjustment the invoice it adjusts. The
  amount is written "Rs." or uses a bundled font that has the ₹ glyph (the base PDF fonts
  lack it).

### Screens (design system: `PageHeader`, `StatTile`, `EmptyState`, `tableClasses`, `ui/*`)
- **Billing** (`/o/[orgSlug]/billing`, nav section "Billing", `ledger.view`):
  - tiles: invoiced this period, invoices issued, corrections pending;
  - per property, the latest run with status and progress, and "Start run" (period picker →
    preview → confirm);
  - the invoice list with filters for property, period, kind, status and resident search, 20
    per page;
  - empty states that say what to do next.
- **Run** (`/billing/runs/[runId]`): progress that refreshes while running (a client poll that
  calls the kick action), counts, total, "Run again", and the failure reason with "Resume".
- **Invoice** (`/billing/invoices/[invoiceId]`): header (number, kind, status, dates), lines,
  total, adjustments with links, amount due, "Download PDF", and for `billing.adjust`
  "Adjust" and "Void" dialogs. Each dialog carries an idempotency key and shows the threshold
  note.
- **Other pages:** `/billing/invoices/new` (ad-hoc), `/billing/approvals`, and
  `/billing/settings` (per property: cycle start month and charge templates).
- **Resident page:** a "Billing" panel with the stay charges (add and end for
  `billing.configure`) and the resident's invoices.
- **Portal** (`/portal/invoices`, nav item "Invoices"):
  - the resident's own invoices, newest first: number, period, total, amount due, status, due
    date;
  - the detail page with lines and adjustments and "Download PDF";
  - a void invoice is marked.
- **Forms and money:**
  - all forms show rupees and send paise; errors appear inline next to their field;
  - buttons are disabled while pending; 320 px and keyboard paths work;
  - money is formatted `en-IN` (`formatPaise`).

### Audit (one row per write, in its transaction)
New `AUDIT_ACTIONS`: `billing_settings.updated`, `charge_template.saved`,
`charge_template.archived`, `stay_charge.added`, `stay_charge.ended`, `cycle_run.started`,
`invoice.issued`, `invoice.adjusted`, `invoice.credited`, `invoice.late_fee_added`,
`invoice.voided`, `correction.requested`, `correction.approved`, `correction.rejected`. Jobs
themselves are not audited, only the business writes they make. A job's audit row carries the
job id as its correlation id.

### Errors (deltas against doc 03 §3.3/§3.6)
- **New:**
  - `ADJUSTMENT_EXCEEDS_TOTAL` (409), `HAS_ADJUSTMENTS` (409), `HAS_PAYMENTS` (409; reserved,
    raised only once feature 6 records payments);
  - `SELF_APPROVAL_NOT_ALLOWED` (403; doc 03 already names it for settlement).
- **Reused:** `INVALID_TRANSITION`, `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`,
  `ORG_READ_ONLY`.
- **Dropped:** `RUN_EXISTS` (the existing run is returned) and `NEEDS_APPROVAL` (a result
  status, not an error).
- **New actions:** `setBillingSettings`, `previewCycleRun`, `archiveChargeTemplate`,
  `approveCorrection`, `rejectCorrection`, and `continueCycleRun` (the kick from the run page,
  `billing.run`).
- **Changed:** `setStayCharges` becomes `addStayCharge` ✱ / `endStayCharge`.

## Acceptance criteria
- AC1: (ADR-010, invariant 9) Inside `withTenant`:
  - `enqueue` writes a job that commits with the transaction; a rolled-back transaction leaves
    no job;
  - a second enqueue with the same `dedup_key` returns the first job.
  - `runJobs` with a fake clock:
    - runs only jobs whose `run_after` ≤ now and marks them `succeeded`;
    - a throwing handler is re-queued with backoff and its attempts counted, and is `dead`
      after `JOB_MAX_ATTEMPTS` with a `last_error` free of personal data;
    - a handler that reports "more to do" is re-queued without counting an attempt;
    - a `running` job whose lease expired is claimed again;
    - two concurrent `runJobs` calls on separate connections never run one job twice.
- AC2: (ADR-023, route, isolation)
  - `POST /api/jobs/run` with the right bearer → 200 `{processed, remaining}` and due jobs run;
  - a wrong or missing bearer → 401 with no job touched;
  - no `JOB_RUNNER_SECRET` configured → 404; `GET` → 405;
  - the `jobs` table has RLS enabled and forced: inside organisation B's `withTenant`, A's jobs
    are invisible and can't be inserted, updated or claimed.
- AC3: (KD70, F12.2)
  - Raising an emergency ticket writes one `maintenance.emergency_mail` job per distinct
    recipient in the ticket's transaction;
  - the kick sends them after commit (captured mail);
  - a failing send is retried and then succeeds with one mail per recipient;
  - a ticket whose transaction rolls back leaves no job and sends no mail;
  - the `emergency_routed` event and the maintenance tests' expectations are unchanged.
- AC4: (F7.1, unit) The period function returns `[start, end)` for each cycle, for billing day
  1 and 28 and cycle start months 1 and 7, including February in leap and non-leap years and a
  year boundary. A run's target for a stay is the end of the stay's period that contains the
  run's period start, or the stay's end if earlier.
- AC5: (F7.4, unit) Rounding and proration, in integers:
  - `round_half_up` on the spec's examples: `435484` + `464516` = `900000`; `500.01` for
    1,000.01 over 15 of 30 days; `1333333` for 8,000 × 3 over 50 of 90 days;
  - a full period gives exactly rate × months;
  - a negative line is the negated rounded amount;
  - property tests over random rates and day counts: 0 ≤ line ≤ period rent, and a period split
    at any day into two prorations is within 1 paisa of the period rent.
- AC6: (F7.1, F7.3, tracer) With billing day 1, a monthly stay checked in before 1 Jan 2027
  (rate 9,000, deposit 10,000) and one checked in on 12 Jan, starting the 1 Jan 2027 run and
  running its job:
  - one cycle invoice per resident: a 9,000.00 `rent` line, and a proration line for 12
    Jan–1 Feb (20 of 31 days);
  - one deposit invoice per stay chain;
  - numbers `INV-000001`… without gaps;
  - due date 1 Jan, or the issue date if later; the snapshot holds the shown fields;
  - one `invoice.issued` audit row per invoice and one `cycle_run.started`;
  - one ledger transaction per invoice summing to zero with the spec's accounts;
  - holds, expected arrivals, cancelled stays and other properties' stays get nothing;
  - the run ends `completed` with its counts and total.
- AC7: (F7 AC "re-run creates no duplicates", N2, ADR-008)
  - `startCycleRun` again while queued or running returns the same run (`existing: true`) and
    no second job;
  - after completion, a second pass issues nothing for residents already invoiced and invoices
    only a resident checked in since;
  - a chunk that throws after some residents rolls back whole, and the retried job finishes
    with each resident invoiced once;
  - a quarterly stay billed in January is skipped by the February and March runs;
  - in every case Σ ledger `receivable` = Σ non-void invoice totals.
- AC8: (invariant 3, concurrency)
  - Five concurrent executions of one run's chunk on separate connections (lease bypassed),
    and five concurrent single-resident billings, leave exactly one non-void cycle invoice per
    (property, resident, period start), gap-free numbers and balanced ledger transactions;
  - inserting, as `app_rw` bypassing the services, a second non-void cycle invoice for the same
    key fails with a unique violation;
  - a void one doesn't block a new one.
- AC9: (doc 02 §2.4, chunking)
  - With `BILLING_CHUNK_SIZE` = 2 and five residents, the job commits three chunks, and the
    run's progress is visible after each chunk;
  - with a kick budget smaller than the work, the action returns partial progress, and
    `runJobs` finishes it later;
  - the kick never runs longer than `JOB_KICK_SECONDS` plus one chunk.
- AC10: (F7.1 validation, preview)
  - A `periodStart` that isn't a billing day, or is after the next period start →
    `VALIDATION_FAILED`;
  - an archived property → `INVALID_TRANSITION`;
  - the preview's count and total equal what the run then issues, and the preview writes
    nothing (no rows, no audit, no job).
- AC11: (F7.1 cycles, settings)
  - With cycle start month January, quarterly, semester and annual stays are invoiced for rate
    × 3/6/12 at their period starts only;
  - a quarterly stay checked in on 10 Feb 2027 is billed on the 1 Mar run for 10 Feb–1 Apr
    (`1333333` at rate 8,000);
  - `setBillingSettings` to July moves the semester periods to Jul–Dec/Jan–Jun for runs after
    it, and writes one `billing_settings.updated` row;
  - a month outside 1–12 → `VALIDATION_FAILED`.
- AC12: (invariant 3 "never changes", invariant 2, database) As `app_rw` inside `withTenant`,
  bypassing services:
  - updating any column of an issued invoice other than the void fields (status → `void`,
    voided at, by, reason) and the set-once PDF fields fails;
  - updating or deleting an invoice line, or deleting an invoice, fails;
  - inserting a line into an already committed invoice fails at commit (the lines no longer
    sum to the total);
  - updating or deleting a ledger transaction or entry fails;
  - a ledger transaction whose entries don't sum to zero fails at commit;
  - reversing one transaction twice fails.
- AC13: (F7.2 charges)
  - A template (fee 1,500/month) attached from 1 Feb to a stay billed through January gives a
    1,500.00 fee line on the 1 Feb run;
  - the same charge attached from 15 Jan after the January invoice was issued is billed only
    from the coverage (1 Feb). January is not charged again, and the form warned;
  - for a stay checked in on 15 Jan and not billed yet, the charge gives a proration line for
    15 Jan–1 Feb (17 of 31 days, 822.58) next to the rent proration.
  - a 1,000 discount from 1 Feb to 1 Mar gives a −1,000.00 line in February and none in March;
  - charges follow a transfer to the new stay;
  - an archived template can't be attached (`INVALID_TRANSITION`);
  - amount ≤ 0, `effectiveTo` ≤ `effectiveFrom`, or a start before the stay → `VALIDATION_FAILED`;
  - a charge on a hold or an ended stay → `INVALID_TRANSITION`;
  - an add retried with the same key returns the first charge;
  - each write is audited once.
- AC14: (F7 AC "discount totals reconcile")
  - An invoice with rent 9,000 + extra 500 and discounts 6,000 + concession 4,000 has its
    concession capped at 3,500 and marked capped, and a total of 0;
  - the total always equals Σ lines;
  - `revenue_rent` and `revenue_fees` in its ledger transaction equal the line sums by kind.
- AC15: (F7.2 extras, ad-hoc)
  - `issueAdhocInvoice` with two lines issues one `adhoc` invoice with a number, snapshot,
    ledger and audit;
  - lines totalling < 0, 0 or more than 20 lines, a due date in the past, or a resident without
    a checked-in stay in that property → `VALIDATION_FAILED` / `NOT_FOUND` as specified;
  - a retry with the same key returns the first invoice;
  - no late-fee job is enqueued.
- AC16: (F7.4 adjustments, A6)
  - An adjustment of −500.00 by an accountant issues an `adjustment` invoice linked to the
    original, with its own number and a ledger transaction (`receivable` −500), and audits
    `invoice.adjusted`. The original's row and lines are unchanged and its amount due drops
    by 500;
  - +30,000 (threshold 25,000) answers `pending_approval` and audits `correction.requested`;
  - the requester's approval → `SELF_APPROVAL_NOT_ALLOWED`; the owner's approval issues it and
    audits `correction.approved`; a rejection audits `correction.rejected` and issues nothing;
  - approving twice → `INVALID_TRANSITION`;
  - an amount that would take the adjusted total below 0 → `ADJUSTMENT_EXCEEDS_TOTAL`;
  - adjusting a void invoice or an adjustment → `INVALID_TRANSITION`;
  - a retry with the same key returns the first result.
- AC17: (F7.4 void)
  - Voiding a cycle invoice with a reason sets `void` and writes a reversing ledger transaction
    (the resident's `receivable` returns to its earlier sum), and audits `invoice.voided`;
  - the run's next pass issues a new invoice for that resident with the next number;
  - an invoice with a non-void adjustment → `HAS_ADJUSTMENTS`; void twice →
    `INVALID_TRANSITION`;
  - an invoice of 30,000 or more → `pending_approval` under the same rules as AC16.
- AC18: (F7 AC "mid-month transfer totals reconcile", F3 AC)
  - A stay at 9,000 billed for January is transferred on 16 Jan to a bed at 12,400. The 1 Feb
    run issues:
    - a `stay_credit` adjustment against the January invoice of −4,645.16 (`464516`, 16 of 31
      days), which also mirrors that stay's January charge lines pro rata;
    - a February cycle invoice with a proration of 6,400.00 for 16 Jan–1 Feb and rent of
      12,400.00;
  - January's net is 4,354.84, the 15-day proration;
  - a second pass adds no credit;
  - a cross-property transfer gives the credit in the old property and the new stay's
    invoice in the new property's run;
  - Σ ledger `receivable` = Σ non-void invoice totals.
- AC19: (F7.2 late fees, fake clock) A cycle invoice is issued with a late fee of 200, grace 5
  days and due 1 Feb:
  - the job is due at the start of 7 Feb (property time zone): one millisecond before, the
    runner does nothing;
  - at that instant it issues one `late_fee` adjustment of 200.00 with a system-actor
    `invoice.late_fee_added` row;
  - running the job again, or enqueueing it again, adds none (the unique index holds under two
    concurrent runs);
  - an invoice whose amount due is 0 (fully credited) gets none; a void invoice gets none;
  - a late fee of 0 enqueues no job;
  - a read-only organisation's job is deferred by one day.
- AC20: (F7.3 PDF, ADR-011)
  - `GET /api/invoices/:id/pdf?org=` as an accountant in scope, and as the invoice's resident,
    → 302 to a presigned URL serving an attachment named `INV-…pdf` whose bytes start with
    `%PDF`;
  - the first call stores the object once (two concurrent first calls store one), and the
    second doesn't render again;
  - a void invoice serves a different, VOID-marked PDF;
  - each refusal gives the same 404 body: signed out, no `org`, another organisation, a
    property outside the scope, a warden, maintenance, another resident, an unknown id.
- AC21: (FR-15, own records) A resident's `/portal/invoices` lists only their own invoices
  (number, period, total, amount due, status, due date), and the detail shows lines and
  adjustments. Another resident's invoice id → `NOT_FOUND`. No other resident's name appears
  in any snapshot they can read.
- AC22: (reads, scope)
  - The invoice list filters by property, period, kind, status and resident, 20 per page,
    in a stable order; a bad filter → `VALIDATION_FAILED`;
  - an accountant scoped to P1 sees no P2 invoice, run or template, and gets `NOT_FOUND` on
    their ids;
  - warden and maintenance get 403 on every `/billing` page and don't see the nav section;
  - the resident page's Billing panel shows the charges and invoices to `ledger.view` holders,
    with edit controls only for `billing.configure`.
- AC23: (permission matrix, doc 03 §3.5, read-only)
  - Owner, admin and accountant can configure, preview, run and issue ad-hoc invoices;
  - owner and accountant can adjust, void, approve and reject; an admin → `FORBIDDEN`;
  - warden and maintenance → `FORBIDDEN` on every billing action; a resident → `FORBIDDEN` or
    `NOT_FOUND`;
  - a scope miss → `NOT_FOUND`;
  - a read-only organisation → `ORG_READ_ONLY` on every billing write with nothing changed,
    while lists, detail and PDF still work;
  - a running cycle run of an organisation that turns read-only stops `failed` with
    `ORG_READ_ONLY` and resumes after renewal.
- AC24: (invariant 5, 6; isolation and audit)
  - Every new action with another organisation's ids → `NOT_FOUND` and nothing changes;
  - every new table (`jobs`, `billing_settings`, `cycle_runs`, `invoice_sequences`,
    `invoices`, `invoice_lines`, `invoice_corrections`, `charge_templates`, `stay_charges`,
    `ledger_transactions`, `ledger_entries`) has RLS enabled and forced;
  - each write writes exactly one complete audit row (actor or system, role, entity, property,
    reason where required);
  - the cross-tenant sweep lists every new action and audit case.
- AC25: (demo, ADR-017)
  - After `pnpm db:seed-demo`, DEMO-1 has completed runs for last month and this month with
    invoices for the occupied stays, including a prorated one, a transfer credit, deposit
    invoices, one manual adjustment, one late fee on last month's invoice and one pending
    correction;
  - the demo resident sees their invoices in the portal and downloads a PDF;
  - seeding twice changes nothing.

## Edge cases and failure modes
- **Double click / retry:**
  - start returns the existing run; ad-hoc, add-charge and adjust carry idempotency keys
    (ADR-008);
  - void and approve twice → `INVALID_TRANSITION`;
  - the cycle key and the late-fee index make retried jobs harmless.
- **Overlapping runners:** the lease and `SKIP LOCKED` keep one runner per job. The run row is
  locked per chunk.
- **Lock order** (no deadlocks): every billing write locks the run (if any), then the resident,
  then invoices in id order, then the organisation's `invoice_sequences` row last.
- **Crash mid-chunk:** the transaction rolls back; the lease expires; the job resumes from the
  run's cursor.
- **A run in a property with no billable stays:** it completes with zero invoices, and the run
  page says so.
- **Time zones:** dates are the property's calendar dates (`propertyDate`). The late-fee instant
  is the start of the day in the property's time zone, stored UTC. Tests use the fake clock.
- **Billing day 28 and February:** periods always start on the billing day (1–28), so every
  month has it.
- **Stay start before the first run:** the first invoice catches up from `billing_start`.
- **Charges and coverage:** a charge added after its days were billed applies only from the
  coverage. The form warns, and the fix for the past is an adjustment.
- **Transfer before the period was billed:** no credit is needed. Each stay is billed for its
  own days.
- **Cross-property transfer:** two invoices that period, one per property (see
  Interpretations).
- **Discounts larger than charges:** capped, never a negative cycle invoice.
- **Credits round per line:** the credited total never exceeds what was billed for those days.
- **Amounts:** paise are bigint in the database and `number` in TypeScript (safe below 2^53);
  inputs are capped at 10^12 paise.
- **PDF storage write fails:** 503 `INTERNAL`, nothing recorded, the next download tries again.
- **Another organisation's or property's ids:** `NOT_FOUND`, never `FORBIDDEN`.
- **Large organisation:** 17,000 residents means about 34 chunks over about 2 runner calls
  (doc 02 §2.4). A pilot finishes in the starting request's kick.
- **Scheduler missing:** cycle runs still finish through the run page's kicks. Late fees wait
  for any runner call. Ops sees `remaining` > 0 in the route's answer.

## Non-functional
- **Speed** (doc 10 §10.1):
  - each billing action is one short transaction, p95 under 300 ms server time;
  - a chunk of 500 residents takes about 1.5 s (doc 02 §2.4);
  - the invoice list is one query on `invoices(org_id, property_id, period_start DESC, id)` and
    `invoices(org_id, resident_id, period_start DESC, id)`;
  - the coverage of a chunk's stays is read in one grouped query (no per-stay query);
  - first PDF render under 2 s.
- **Limits** (env, `src/server/env.ts`): `JOB_RUNNER_SECRET`, `JOB_BATCH_SECONDS`,
  `JOB_KICK_SECONDS`, `JOB_MAX_ATTEMPTS`, `BILLING_CHUNK_SIZE`, `APPROVAL_THRESHOLD_PAISE`;
  `PAGE_SIZE` for lists.
- **Integrity:**
  - invariants 2, 3, 6 and 9 hold in Postgres: unique cycle key, invoice and ledger
    immutability triggers, the deferred zero-sum and lines-sum triggers, the unique late-fee
    and deposit indexes, and the unique reversal;
  - a test helper `assertBillingInvariants(orgId)` checks Σ ledger `receivable` = Σ non-void
    issued totals per resident, and every transaction sums to 0.
- **Accessibility:** 320 px, keyboard, labelled fields, errors next to their field, the submit
  disabled while pending, and progress announced politely (`aria-live`).
- **Logs:** job outcomes log type, job id, organisation id, attempts and error code, never
  payload contents or names. Refusals log their code with invoice and stay ids.
- **Dependencies:** `@react-pdf/renderer` (ADR-016, already accepted; install in ticket 05, add
  it to `serverExternalPackages` if the build needs it). No date library: period arithmetic is
  integer date math in `src/lib/billing/`.

## Interpretations (open questions resolved here)
| Question | Decision | Based on |
|---|---|---|
| Does billing write ledger rows? | Yes. Issuing, adjusting and voiding post balanced transactions to the ledger core built here. Feature 6 adds payment postings, allocations and the ledger view | doc 04 §4.5 cycle run ("ledger +receivable") and §4.2.6 postings ("Rent/fee charge (invoice issued)"); doc 02 §2.4 ("insert invoice + lines + ledger entry") |
| How will payments read an invoice's balance? | Through `amountDue(tx, invoiceIds)` in `src/server/billing/balance.ts`: total + non-void adjustments − allocations (0 until feature 6). Feature 6 changes only that function and the paid statuses | ADR-006; doc 04 invariant 4; GLOSSARY "Dues" |
| In advance or in arrears? | In advance: a run bills each stay to the end of its period that contains the run's period start; missed or late days catch up on the next run (A80) | PRD monthly journey "generate cycle → review → notify → pay"; doc 04 §4.5 |
| Which periods can be run, and can a run be repeated? | Any billing-day date up to the next period start. A completed run can run again as a pass that bills only what is missing (A80) | PRD AC "rerunning cycle creates no duplicates"; doc 03 `startCycleRun` idempotent |
| What is unique: per resident, or per resident and property? | One non-void cycle invoice per (organisation, property, resident, period start). Doc 04's index omits the property, which a cross-property transfer with stays in two properties in one period would break (A81) | doc 04 §4.2.5; allocation allows cross-property transfers; cycle runs are per property |
| Draft invoices for review before issue? | No drafts: the preview is the review, the run issues, and corrections are adjustments or voids | doc 04 §4.5 cycle run (insert as issued); F7.4 |
| Deposit: line or invoice? | A separate `deposit` invoice, once per stay chain, issued with the stay's first cycle invoice; not on transfer (A83) | GLOSSARY invoice kinds; doc 04 check-in flow (deposit invoice); allocation spec (deposit invoices are billing's) |
| Proration and rounding | Daily, `round_half_up(period_rent × days / days_in_period)` per line, in integers; total = Σ lines | doc 01 §1.4 (confirmed in grilling Q5); ADR-006 |
| Semester and the other long cycles | Anchored on a per-property cycle start month (default January), stored in billing's own `billing_settings` table so feature 2's `properties` stays untouched (A87) | doc 01 §1.4 "6-month cycle with a configurable start month" |
| How charges work | Recurring monthly amounts per stay with effective dates, prorated like rent, following transfers. One-off charges are ad-hoc invoices. Discounts and concessions are capped at the invoice's charges (A84) | doc 04 §4.2.5 `stay_charges`, `charge_templates`; F7.2; P33 |
| A rate change without a move (TD61) | A recurring extra or discount from a date; the stay's rate snapshot never changes | allocation spec, out of scope "a later billing adjustment"; P34 |
| Transfer mid-period after billing | A system `stay_credit` adjustment against the billed invoice, mirroring its lines pro rata, without approval; the new stay's days catch up on the next run (A82) | F7.4 "corrections via adjustments"; F3 AC "transfer preserves past billing"; doc 04 §4.5 transfer note |
| What is an adjustment? | A new invoice of kind `adjustment` linked to the original (its own number, PDF and ledger transaction). Its total may be negative. It is not separately payable; it changes the original's amount due | GLOSSARY "Adjustment: a new line/invoice with its own ledger entry"; doc 04 §4.2.5 |
| Maker-checker for adjustments and voids | Below `APPROVAL_THRESHOLD_PAISE` the requester's confirmation applies it; at or above it, another `billing.adjust` holder approves. System credits and late fees need no approval (A85) | ADR-006 ("refunds and adjustments always pass an approval step"), A6, doc 02 §2.10 |
| Late fee | A flat property amount once per cycle invoice, applied by a job at `due_date + grace_days + 1` if the amount due is > 0, as an adjustment; the policy is snapshotted at issue (A86) | doc 01 §1.4 "flat amount after N grace days, once per invoice"; doc 04 §4.5 "late fees are a separate job" (refined: a job per invoice, not a daily sweep, so no cross-organisation scan) |
| Who reads invoices? | `ledger.view` (owner, admin, accountant; resident own); no new permission | doc 03 §3.5 (`ledger.view` is the financial-records read, already ◐ for residents and in `SUPPORT_VIEW_PERMISSIONS`) |
| Notifications on issue | None in this feature; communications part 2 adds them on the outbox | doc 09 row 11 (communications owns channels, preferences, reminders); communications part 1 runs in parallel |
| How do jobs run on Amplify? | ADR-023: tenant `jobs` rows, a runner that walks organisations, `POST /api/jobs/run` for the 5-minute scheduler, and a bounded in-request kick after commit; `after()` isn't used (A89) | ADR-010; doc 07 §7.6; Next.js `after` needs the platform's `waitUntil`, which Amplify doesn't document |
| PDF storage | Rendered at the first download from the snapshot, stored once privately, 60 s presigned GET; a void invoice gets a separate VOID-marked PDF (A88) | ADR-011, ADR-016; doc 03 §3.4 file routes |

**Register** (doc 01 §1.6, ticket 06 writes them):
- **A80**: in-advance runs with catch-up; re-runs; run periods up to the next one.
- **A81**: one cycle invoice per property, resident and period.
- **A82**: stay credits.
- **A83**: deposit invoice per stay chain.
- **A84**: stay charges and the discount cap.
- **A85**: maker-checker on adjustments and voids, and the adjusted total ≥ 0.
- **A86**: the late-fee job.
- **A87**: cycle start month.
- **A88**: invoice PDF storage and gap-free numbers across kinds.
- **A89**: the job runner model.

## Decisions
- **ADR-023** (placeholder in `docs/decisions/08-decisions.md`, the coordinator numbers it)
  refines ADR-010:
  - jobs are tenant rows behind RLS, not a global table;
  - the runner walks organisations;
  - the outbox is the jobs table;
  - work starts with a bounded in-request kick plus the scheduled route;
  - `after()` is not used;
  - leases, backoff and dead jobs;
  - payloads hold ids only;
  - the module is reusable by any feature through `enqueue` and a handler registry.
- **Doc 04 changes in ticket 06:**
  - the cycle invoice key gains `property_id` (A81);
  - invoice kinds gain `adjustment`, with `adjusts_invoice_id` and `adjustment_reason`;
  - `jobs` is a tenant table;
  - `billing_settings` and `invoice_corrections` are added;
  - the late-fee line sits on its own adjustment invoice instead of `late_fee_applied_at`.
- **No new permission:** the existing matrix covers every action; `PERMISSION_KIND` already
  classifies them.
- **Seams:**
  - `amountDue` (feature 6);
  - `reconcileEndedStay` (feature 7);
  - `enqueue` and `registerJob` (communications part 2, subscriptions part 2's export);
  - `FileStorage.putObject` (also wanted by the organisation export).
