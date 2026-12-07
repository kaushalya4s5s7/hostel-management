# Glossary

The words used in code, tests, commits and docs. Use the **term**, not the synonyms under
_Avoid_. An overloaded word becomes a bug.

## Tenancy and access

**Organisation**: The tenant: one operator's account (a PG business, a hostel company).
Every tenant-owned row has `org_id`. _Avoid_: tenant (in UI), company, account, customer

**Property**: One physical hostel/PG site belonging to an organisation. _Avoid_: hostel (as a
record), building, branch, site

**Membership**: A user's role in one organisation, with a property scope. One user can have
several memberships (roles). _Avoid_: account, staff record, user role

**Role**: One of: owner, admin, warden, accountant, maintenance, resident (org roles);
platform_admin, support_operator (platform roles). _Avoid_: user type, level

**Property scope**: The properties a membership may act on (`all_properties` or an explicit
list). _Avoid_: access list, branch access

**Permission**: A named action checked by `authorize()` (e.g. `payment.record`). _Avoid_: right, capability, privilege

**Ctx**: The server-side request context (user, organisation, active role, property scope)
built from the session. _Avoid_: session (that's the auth record), user object

**Support access grant**: A time-limited, audited, owner-approved permission for a support
operator to view an organisation's data. _Avoid_: impersonation, admin login

## Inventory

**Block / Floor / Room**: The physical hierarchy inside a property. _Avoid_: wing, level, unit

**Room type**: A template for rooms (capacity, amenities) with dated rate cards. _Avoid_: category, plan

**Rate card**: A room type's monthly rent and deposit from an effective date. _Avoid_: price list, tariff

**Bed**: The allocatable unit. Identified by a `code` unique within its property. _Avoid_: slot, seat, space

**Bed condition**: The physical readiness set by staff: `ready`, `cleaning`, `maintenance`,
`blocked`. _Avoid_: status (ambiguous)

**Bed state**: What the board shows, derived: Vacant, Reserved, Occupied, Cleaning,
Maintenance, Blocked. Never stored. _Avoid_: bed status

**Sellable bed**: A non-archived bed with condition `ready`. **Sellable vacancy** = sellable
beds with no active stay or live hold. _Avoid_: available bed, free bed

**Physical capacity**: All non-archived beds, whatever their condition. _Avoid_: total beds (ambiguous)

## Residents and stays

**Resident**: A person who stays (or will stay) at a property. Statuses: prospect, active,
notice, checked_out. _Avoid_: tenant, student, guest, occupant

**Hold**: A temporary reservation of a bed for a resident until `hold_expires_at`. A hold whose
time has passed counts as vacant. _Avoid_: booking, block (block is a building part)

**Stay**: A resident's assignment to one bed over a date range `[start, end)`, with a snapshot
of the agreed rate and deposit. _Avoid_: allocation (as a noun for the record), booking, tenancy

**Expected arrival**: A stay that is assigned but not yet checked in (bed state Reserved). _Avoid_: pending stay

**Check-in**: The confirmed physical arrival. It starts occupancy and billing. _Avoid_: move-in, onboarding (that's documents and profile)

**Occupancy**: A checked-in, active stay. Physical exit ends it. _Avoid_: residency

**Transfer**: Ending one stay and starting another on a different bed in one transaction. _Avoid_: move, shift, reallocation

**Onboarding**: The resident's profile, documents and agreement completion (can be resumed). _Avoid_: registration, check-in

## Money

**Paise**: All amounts are integers in paise (₹1 = 100 paise). _Avoid_: amount in rupees, float, decimal

**Billing cycle**: How often a stay is invoiced: monthly, quarterly, semester (6 months), annual. _Avoid_: plan, frequency

**Billing period**: The date range one cycle invoice covers, anchored at the property's billing day. _Avoid_: month (not always a month)

**Cycle run**: One generation of cycle invoices for a property and period. _Avoid_: billing job, batch

**Invoice**: An issued demand for payment; immutable once issued. Kinds: cycle, adhoc,
deposit, adjustment, settlement. _Avoid_: bill, demand, challan

**Invoice line**: One charge or credit on an invoice: rent, deposit, fee, extra, discount,
concession, proration, late fee, adjustment. _Avoid_: item, entry

**Proration**: Charging rent for part of a billing period by actual days. _Avoid_: pro-rata (in code)

**Adjustment**: A correction posted as a new line/invoice with its own ledger entry; never an
edit. It is an invoice of kind `adjustment` linked to the invoice it corrects (a manual
correction, a credit for an ended stay, or a late fee). _Avoid_: edit, correction (as a verb on an invoice)

**Correction**: A request to adjust or void an invoice, which may wait for a second approver
(`invoice_corrections`). _Avoid_: change request, amendment

**Coverage**: The end of the days a stay's rent has been billed for; the next run bills from
it. _Avoid_: paid-through, billed-to

**Amount due**: What an invoice still asks for: its total, plus its live adjustments, minus
payments (`amountDue`). _Avoid_: balance, outstanding (for one invoice)

**Cycle start month**: The month quarterly, semester and annual billing periods count from
(a per-property billing setting, default January). _Avoid_: fiscal year start

**Payment**: Money received from a resident (offline or online). States: pending, succeeded,
failed, reversed. _Avoid_: transaction, collection

**Payment claim**: A payment a resident reports, with a proof file; `pending` until staff review the proof (accept records it, reject fails it). _Avoid_: proof payment

**Checkout**: The provider's hosted page for one online payment (for the simulated provider, the app's own). _Avoid_: order (a provider word)

**Provider event**: One verified webhook call from the payment provider, stored once per organisation and event id, without its raw payload. _Avoid_: callback (in code)

**Statement**: The resident ledger as a resident or staff member reads it: one row per ledger transaction, with the running dues and the deposit held apart. _Avoid_: passbook

**Payment method**: `cash`, `bank_transfer`, `upi_offline` (money paid to the hostel directly) or `online` (through the provider).

**Allocation**: The part of a payment applied to one invoice (oldest due first). _Avoid_: settlement (that's checkout), mapping

**Advance credit**: Payment money not yet allocated to an invoice. _Avoid_: overpayment, wallet

**Receipt**: The immutable proof of a succeeded payment, numbered per organisation. _Avoid_: invoice (different document)

**Ledger entry**: An append-only signed record on a resident's account. _Avoid_: transaction, journal line

**Account**: The ledger bucket of an entry: receivable, deposit_liability, revenue,
refund_payable, write_off. _Avoid_: wallet, balance

**Dues**: Σ receivable entries for a resident: what they owe now. _Avoid_: balance (ambiguous), outstanding (in code)
**Command centre**: the metrics part of the Overview page (occupancy, sellable vacancy, arrivals, overdue dues, open tickets). _Avoid_: dashboard (in code), home
**Metric**: one number of the command centre; its **drill-down** is the list it counts. _Avoid_: KPI, widget
**Expense**: money the organisation spent for a property (category, vendor, amount, date, mode, optional receipt); voided, never edited. _Avoid_: cost, bill, purchase
**Expense receipt**: the vendor's proof for an expense (a `documents` row of kind `receipt`); not a payment receipt. _Avoid_: bill, invoice
**Report export**: one generated file (CSV, Excel or PDF) of one report with its filters, downloaded through a short-lived link; not the organisation export. _Avoid_: download, dump

**Finance report**: income billed (accrual) and money received (cash) for a date range and a property, with dues, deposits and expenses; deposits are never income. _Avoid_: P&L, profit report, accounts
**Overdue**: an invoice past its due date with an amount due above 0 (the grace days only delay the late fee). _Avoid_: late (that is a late arrival or the late fee)

**Deposit held**: Σ deposit_liability entries: security money owed back to the resident,
never revenue. _Avoid_: deposit balance, caution money (in code)

**Reconciliation**: Matching provider settlements to payments and flagging what doesn't match. _Avoid_: settlement (that's checkout)

**Provider settlement**: A payment provider's payout record (gross, fee, net). _Avoid_: payout (in code)

## Checkout

**Notice**: A resident's timestamped intention to leave; the original is preserved. _Avoid_: vacate request, resignation

**Exit date**: The computed departure date (notice time + policy notice days); **physical
exit** is the confirmed actual departure. _Avoid_: checkout date (ambiguous)

**Settlement**: The checkout calculation and approval: deposit held − deductions − dues offset =
refundable. _Avoid_: final bill, F&F

**Deduction**: An itemised, evidenced amount kept from the deposit. _Avoid_: fine, penalty, charge

**Refundable balance**: What the organisation must return after the settlement. Never negative. _Avoid_: refund amount (that's what was paid out)

**Refund**: The recorded payout of the refundable balance; at most one per settlement. _Avoid_: return, payback

**Computed exit date**: The notice's submission date (property time zone) plus the property's notice days. The *intended* exit date is the one the resident names. _Avoid_: last day, vacate date

**Inspection**: The room checklist and notes recorded on a settlement. _Avoid_: audit, survey

**Dues offset**: The part of the deposit that pays the resident's dues at settlement. _Avoid_: adjustment, set-off

**Credit due**: What the organisation owes the resident besides the deposit (dues below zero, typically a stay credit); refunded with the deposit. _Avoid_: overpayment

## Operations

**Ticket**: A maintenance request or complaint with a status timeline. _Avoid_: complaint (in code), issue, request

**Task**: A unit of work assigned to a staff membership, optionally linked to a ticket. _Avoid_: job (that's background work), to-do

**Announcement**: A message to residents/staff targeted by property and role. _Avoid_: notice (that's checkout), broadcast

**Notification**: An in-app message to one user, deduplicated per intended event. _Avoid_: alert, message

**Inbox**: A user's list of notifications in one organisation, newest first, with an unread count. _Avoid_: mailbox (that's `/dev/mailbox`), feed

**Email delivery**: One email to one user, with its status (queued, sending, sent, failed, skipped, bounced) and a masked address. _Avoid_: message, send log

**Notification preference**: A user's choice, per organisation, kind and channel (in-app or email), whether to receive it. Every change is audited as the record of consent. _Avoid_: setting, subscription

**Stage (reminder)**: One day relative to an invoice's due date (`-3`, `0`, `3`) on which a dues reminder is due; the current stage is the largest whose day has come. _Avoid_: step, level, nudge

**Scheduled announcement**: An announcement written now and published by a job at `publishAt`; cancel it until then. _Avoid_: draft, queued announcement

**Bounce**: SES telling us a message could not be delivered (permanent) or the recipient marked it as spam (complaint); the delivery becomes `bounced` and is never retried. _Avoid_: undelivered, rejected (that is the provider refusing at send)

**Essential (notification)**: A kind and channel that is always on and can't be turned off: the inbox itself and urgent announcements. _Avoid_: mandatory, forced

**Reminder**: A scheduled dues notification for an open invoice (before, on, after the due date). _Avoid_: nudge, follow-up

## Platform

**Plan**: A subscription tier with quotas (beds, properties) and features. _Avoid_: package, tier (in code)

**Subscription**: An organisation's current plan and status: trialing, active, grace,
read_only, closed. _Avoid_: license

**Entitlement**: A plan-based permission or quota checked before a write. _Avoid_: limit (ambiguous), feature flag

**Read-only**: The subscription state after grace: data visible and exportable, no writes. _Avoid_: locked, suspended

**Import batch**: One uploaded spreadsheet with its mapping, dry-run results and commit status. _Avoid_: upload, migration (as a record)

**Import row**: One data row of an import batch's file, with its values, errors, resolution and the record it created. _Avoid_: line, entry

**Cutover date**: The date the old system's figures are as of; opening balances (and, in part 2, occupancy) are counted from it. _Avoid_: go-live date, migration date

**Dry run**: Validation of an import batch that writes no domain rows. _Avoid_: preview (that's the UI), test import

**Opening balance**: A resident's dues carried over from a previous system, with provenance. _Avoid_: initial balance, migration balance

**Audit entry**: An append-only record of who changed what, when, why. _Avoid_: log (that's operational logs), history

**Job**: A unit of background work in the jobs table (also used as the outbox). _Avoid_: task (that's staff work), worker, cron

**Demo organisation**: The seeded organisation flagged `is_demo`, used by the public demo sign-in. _Avoid_: test org, sandbox

**Retired demo organisation**: A former demo organisation after a nightly reset: slug `demo-hostels-retired-<YYYYMMDD>`, memberships revoked, subscription closed; purged after `DEMO_RETIRED_KEEP_DAYS`. _Avoid_: old demo, archived demo, demo backup

**Organisation export**: The zip of CSV files holding every record of an organisation, prepared for its owner and downloaded through a short-lived link. _Avoid_: backup, dump, data download

**Closure**: The owner's act of closing an organisation: it becomes read-only for the owner and residents and unreachable for other staff, until it is reopened or purged. _Avoid_: delete account, cancel account, deactivate

**Retention window**: The `CLOSURE_RETENTION_DAYS` between closure and purge, during which the owner can reopen. _Avoid_: grace period (that is the time after a plan lapses), cooling-off

**Purge**: Deleting an organisation's stored files and anonymising its personal data after the retention window, by a platform admin; append-only records stay. _Avoid_: delete account, wipe, erase

**Portal access phase**: Whether a resident's portal is `current`, `former` (the property's retention window after checkout, read-only) or `ended` (only the access-ended page). Computed per request. _Avoid_: account status, expiry

**Former resident**: A resident with status `checked_out` whose last stay ended inside the retention window; they keep read access to receipts, documents and contacts. _Avoid_: ex-tenant, alumni
