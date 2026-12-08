# 1. Requirements

Sources: `docs/product/PRD.md` (the product) and the TrainX assignment brief (the
constraints). Terms follow `GLOSSARY.md`. Anything not in either source is tagged
**[added] An** and listed in §1.6.

## 1.0 What kind of problem this is

This is **detailed design inside a fixed architecture**. The brief fixes the architecture:
one Next.js application serving both frontend and backend, deployed to a public live link
(AWS Amplify Hosting, ADR-015). The design work is the data model, the constraints that
encode invariants, money rules, concurrency, authorisation and lifecycle state. We keep **one
application and one database** and put seams at storage, email, payments, jobs and the clock
(ADR-001).

**Scope = PRD Phase 1 commercial MVP: FR-01…FR-17** (PRD §14), for private hostels and PGs of
roughly 30–300 beds (PRD §1, §17).

## 1.1 Functional requirements

Each `Fn` maps 1:1 to PRD `FR-n`. Sub-ids come from the PRD's functional requirements, rules
and acceptance criteria (ACs). Every Fn also inherits the PRD's common ACs: **negative
permission and retry tests pass; important changes are auditable** (→ N5, N7, N8).

### F1. Organisation and multi-property setup (FR-01)
- F1.1 Create an organisation and its properties, with buildings/blocks and floors.
- F1.2 Configure per property: timezone, policies (notice period, billing day, late fee,
  deposit rules), accommodation mode, amenities and staff scopes.
- F1.3 Archive (never delete) a property that has history; history is preserved.
- F1.4 One organisation can never access another's data.
- **AC (PRD):** create two properties and show scoped access and portfolio totals.

### F2. Room and bed inventory (FR-02)
- F2.1 Room types, rooms (capacity, floor, amenities, accessibility), beds with identifiers
  and rates.
- F2.2 Bed states: vacant, reserved, occupied, cleaning, maintenance (repair), blocked.
- F2.3 Bed identifiers are unique per property; blocked and maintenance beds cannot be allocated.
- F2.4 Physical capacity and sellable beds are reported separately.
- **AC:** occupancy totals reconcile with bed records; allocating a blocked bed is rejected.

### F3. Bed allocation and transfer (FR-03)
- F3.1 Reserve (hold) a bed for a resident with an expiry; expired holds release the bed.
- F3.2 Assign a resident to a bed with an effective date and agreed rate.
- F3.3 Transfer with effective date, reason and price change; history kept.
- F3.4 Overlapping active stays on one bed are prevented atomically; the old allocation
  closes only when the new one succeeds.
- **AC:** concurrent assignment permits exactly one winner; a transfer preserves past billing.

### F4. Resident onboarding and documents (FR-04)
- F4.1 Resident profile, contacts, emergency contact.
- F4.2 Identity document and agreement uploads; verification status
  (pending / verified / rejected, with retry).
- F4.3 Resumable invitation: the resident completes their own details through an invite link.
- F4.4 Minimise identity data; no mandatory Aadhaar; duplicate review within the organisation.
- **AC:** interrupted onboarding resumes without duplicates; unauthorised file access is denied.

### F5. Bulk migration and opening balances (FR-05)
- F5.1 Downloadable CSV/Excel templates; upload, column mapping and preview.
- F5.2 Validation with row-level errors; duplicate resolution; import report.
- F5.3 Dry run writes nothing; re-running the same batch is idempotent.
- F5.4 Opening balances need provenance (source + note) and confirmation.
- **AC:** invalid rows are isolated; imported totals match the approved source; retry avoids duplicates.

### F6. Check-in and resident history (FR-06)
- F6.1 Confirm arrival, rules acknowledgement, keys issued, assigned bed, effective billing start.
- F6.2 A reservation is not occupancy; cancellation releases the hold; no backdating without
  permission.
- F6.3 Stay timeline per resident.
- **AC:** check-in updates occupancy and billing exactly once; a cancelled arrival stays auditable.

### F7. Recurring billing and invoices (FR-07)
- F7.1 Billing cycles: monthly, quarterly, annual, semester (6-month).
- F7.2 Charge lines: rent, fees, extras, discounts, concessions, late fees, prorations.
- F7.3 Issue invoices as PDF; one invoice per resident per cycle period.
- F7.4 One currency rounding policy; effective-dated rates; issued invoices are corrected only
  by adjustments.
- **AC:** re-running a cycle creates no duplicates; mid-month transfer and discount totals reconcile.

### F8. Payments and receipts (FR-08)
- F8.1 Online payment (UPI/card/bank) through a payment provider; offline cash/transfer
  recorded by staff.
- F8.2 Partial and advance payments; receipt history; payment-proof review.
- F8.3 Online success is established by provider confirmation, never by a client screenshot;
  states pending / succeeded / failed / reversed; no card storage.
- **AC:** duplicate callbacks create one payment; a partial payment leaves the correct dues;
  the receipt is downloadable.

### F9. Reconciliation and resident ledger (FR-09)
- F9.1 Resident ledger showing charges, credits, deductions, receipts and adjustments.
- F9.2 Payments are allocated to invoices; provider settlements are matched; unmatched
  entries are listed.
- F9.3 Corrections are appended (never edited); the deposit is a separate liability;
  overrides are restricted; gross and net provider fees are reconciled.
- **AC:** unmatched money is flagged; the ledger agrees with invoices and receipts;
  historical revisions are visible.

### F10. Notice, checkout and deposit settlement (FR-10)
- F10.1 Timestamped notice; departure date computed from the policy notice period.
- F10.2 Room inspection, itemised deductions, approval request, refund record, bed release.
- F10.3 The original notice is preserved; dispute route; refund ≤ refundable balance;
  physical exit (not notice) ends occupancy.
- **AC:** deposit 10000 − 2000 authorised deductions = 8000 refundable; a duplicate refund is prevented.

### F11. Expenses and basic finance reports (FR-11)
- F11.1 Expenses with category, vendor, receipt file and property.
- F11.2 Reports: collections, dues, deposits held, income, expenses; cash and accrual views.
- F11.3 Deposits are never counted as revenue; adjustments need permission.
- **AC:** reports reconcile to underlying transactions and export with filters.

### F12. Maintenance and complaints (FR-12)
- F12.1 Submit with category, description, photo; assign, prioritise, update status, close or reopen.
- F12.2 The responsible team is shown; emergency issues are routed immediately; attachments
  restricted; closure history immutable.
- **AC:** the resident sees assignment and resolution; a reopened case preserves its timeline.

### F13. Announcements and reminders (FR-13)
- F13.1 Announcements targeted by property and role.
- F13.2 Scheduled dues reminders; channels in-app, email, WhatsApp; delivery status.
- F13.3 Consent and preference handling; retry deduplication; no confidential data in previews.
- **AC:** exactly one scheduled reminder per intended event; delivery failure is visible.

### F14. Staff and task access (FR-14)
- F14.1 Invite individual staff; assign roles and property scopes; assign tasks; revoke access;
  view activity.
- F14.2 Least privilege; no shared logins; revocation ends active sessions.
- **AC:** maintenance staff see assigned work, not financial or identity records.

### F15. Resident portal and documents (FR-15)
- F15.1 Responsive home: room details, payments, dues, complaints, notices, agreements,
  receipts, support contacts.
- F15.2 Own records only; restricted document access after checkout for a configured retention period.
- **AC:** a resident completes a payment and a complaint without staff help; other residents'
  data is denied.

### F16. Operational dashboard and reporting (FR-16)
- F16.1 Occupancy, available sellable beds, arrivals, departures, overdue dues, open tickets;
  filters; CSV/Excel/PDF exports.
- F16.2 Consistent metric definitions; role-scoped; sample data clearly marked.
- **AC:** dashboard counts match detail lists and exports; maintenance beds are excluded from
  sellable vacancy.

### F17. Platform subscriptions and support (FR-17)
- F17.1 Plans, trials, quotas, entitlement checks, subscription status, renewal.
- F17.2 Support cases; organisation data export; account closure.
- F17.3 Grace period, then read-only with export on non-payment; resident and safety records
  never held hostage; support access limited and audited.
- **AC:** plan changes enforce limits consistently; organisation export stays available under policy.

## 1.2 Non-functional requirements (PRD §11, §13)

| ID | Quality | Target / rule |
|---|---|---|
| N1 | Performance | p95 common read/dashboard < 2 s on the pilot workload; bulk work asynchronous with progress; sized for 20 / 200 / 20,000-bed organisations |
| N2 | Reliability | Payments, billing, notifications and imports are idempotent on retry; allocation is transactionally protected |
| N3 | Authentication | Secure login, OTP rate limits, MFA for privileged roles, session revocation and recovery |
| N4 | Authorisation | Deny by default; role + property + record scope enforced on the server and in exports; every sensitive operation tested |
| N5 | Multi-tenancy | Records, files, caches, jobs and reports isolated by organisation; automated cross-tenant negative tests |
| N6 | Privacy | Collect the minimum; private documents; encrypted transport and storage; retention configuration; no unnecessary Aadhaar (PRD §13 DPDP note; no compliance claim) |
| N7 | Audit | Actor, time, action, scope, reason, safe before/after; audit protected from routine edits; no secrets in logs |
| N8 | Integrity of money | Integer minor units; one rounding rule; append-only ledger; deposit liability separate from revenue |
| N9 | Availability | 99.9 % monthly target, measured externally; graceful provider outages |
| N10 | Backup / DR | Automated encrypted backups; RPO 1 h, RTO 4 h (provisional) |
| N11 | Payment security | Authorised provider; signed callbacks; reconciliation; no raw card storage; no custody of funds |
| N12 | Observability | Errors, job backlog and payment mismatches visible; request IDs; structured logs |
| N13 | Accessibility & UX | WCAG 2.2 AA target; keyboard, labels, contrast; works at 320 px; loading/empty/error states; inputs kept after errors; no duplicate submissions; INR and locale dates |
| N14 | Portability | Scoped CSV/Excel/PDF export; documented account closure |
| N15 | Maintainability | Thin transport layer, services, tests for every rule, ADR per trade-off (brief: code quality) |

## 1.3 Key questions and assumptions

| Question | Assumption | How it changes the design |
|---|---|---|
| Launch segment (PRD §17 open decision) | **Commercial first**: PGs and private hostels | Phase 1 roles only; guardian/safety modules (FR-18+) out |
| Geography / currency / time | India; INR; `Asia/Kolkata` default, configurable per property | Integer paise; dates stored UTC, billing dates as calendar dates in the property timezone |
| Scale | Pilot of 15 operators, 30–300 beds each; tested up to 20,000 beds per organisation (N1) | One Postgres; tenant-first indexes; chunked jobs (doc 02) |
| Read/write ratio | Read-heavy (dashboards, lists, portal); bursty writes at billing time | Indexes for lists; billing as resumable batch |
| Durability | Money, ledger, audit, documents: zero loss. Notification delivery: retryable. Sessions: revocable | Append-only ledger + audit; outbox for side effects |

## 1.4 Interpretation decisions (gaps and contradictions)

| Ambiguity / contradiction | Decision | Reason |
|---|---|---|
| PRD says "No implementation is authorized" and plans a Phase 0 discovery (PRD §14, §17) | The brief overrides it: implement Phase 1 now. Discovery items stay as documented assumptions | The brief is the instruction; the PRD is the product description |
| PRD gives phase durations (12–16 weeks) as planning placeholders | Ignored for scope: all of FR-01…FR-17 is built to production standard, in dependency order (doc 09) | Production completeness outranks time hints (SYSTEM-DESIGN A0.7) |
| "Online UPI/card/bank via provider" (FR-08) | Provider adapter; Razorpay **test mode** when keys are present, otherwise a built-in **simulated provider** with the same signed-webhook flow; offline recording always available | A real live merchant account needs KYC; test mode proves the full flow |
| "WhatsApp" channel (FR-13) | Channel interface; **in-app + email (SES)** built; WhatsApp/SMS adapters not built | A WhatsApp Business account and template approval are outside the assignment |
| "OTP" (N3) | Email OTP for verification and password reset; TOTP app MFA for owner/admin | No SMS provider in scope; same security property |
| Semester cycle | A 6-month cycle with a configurable start month | PRD lists it without a definition |
| Late fee | Per property: flat amount after N grace days, once per invoice | PRD lists late fees without a formula |
| Proration | Daily: `round(monthly_rate × days_stayed / days_in_period)` using the rounding rule (ADR-006) | Most common and auditable rule |
| Rounding policy | Round half up to the nearest paisa at line level; invoice total = Σ lines | PRD requires "a" policy |
| "Excel" import/export | `.xlsx` read and write, plus CSV | Explicit in FR-05 and FR-16 |
| Accounting "cash vs accrual views" (FR-11) | Accrual = invoiced charges in the period; cash = payments received in the period | Standard definitions |
| Platform subscriptions (FR-17) | Plans and entitlements enforced; plan changes made by the platform admin; trials and grace periods computed from dates; **no SaaS card billing** | Holding customer funds is out of scope (PRD §12) |
| "Sample data clearly marked" (FR-16) | Demo organisation flagged `is_demo`, with a visible banner | Evaluators need a working demo (brief) |

The interpretations above (semester, late fee, proration, rounding) and the doc 02 thresholds
(₹25,000 second approver at or above, per-org; 48 h bed hold, per property; reminders 3 days
before, on the due day and 3 days after, each sent once and stopped on payment) were
**confirmed by the human in grilling Q5 (2026-12-06)**.

## 1.5 Out of scope (documented, not built)
- PRD Phase 2+ (FR-18…FR-41): attendance, leave/gate passes, visitors, safeguarding, guardians,
  mess, utilities, assets, housekeeping, inspections module, staff rosters, health, admissions,
  public listings, advanced finance, offline mode, native apps, integrations/API, analytics,
  enterprise controls, community, marketplace, hardware, AI.
- Live payment settlement, WhatsApp/SMS sending, KYC/e-sign/DigiLocker, regional languages
  (strings are kept translatable).

## 1.6 Register of added and changed requirements

| ID | Kind | Requirement | Why | ADR |
|---|---|---|---|---|
| A1 | [added] | Public demo: seeded demo organisation with one-click sign-in per role, banner "Demo data" | Evaluators must be able to use the live product (brief) | ADR-017 |
| A2 | [added] | `/api/health` (liveness) and `/api/ready` (DB + storage) | Uptime measured externally (N9) | — |
| A3 | [added] | `X-Request-ID` on every response; structured JSON logs with reason codes | N12 | — |
| A4 | [added] | Simulated payment provider with HMAC-signed webhooks | F8 without a live merchant account | ADR-009 |
| A5 | [added] | Lists: page size default 20, max 100; stable ordering | Bound every list (N1) | — |
| A6 | [added] | Maker-checker for refunds and ledger adjustments above a configurable threshold | PRD §7 asks for configurable thresholds | ADR-006 |
| A7 | [added] | Email verification + email OTP for password reset | Interpretation of "OTP" (N3) | ADR-004 |
| A8 | [added] | Password policy per NIST SP 800-63B-4: 15+ characters without MFA, 8+ with MFA, no composition rules or expiry, blocklist screening | N3 asks for secure login; strict NIST chosen in grilling Q2 | ADR-004 |
| A9 | [added] | Postgres row-level security as a second isolation layer | N4 + PRD §16 Critical risk; chosen in grilling Q3 | ADR-005 |
| A10 | [added] | Owner sign-up limited per client address (`SIGN_UP_MAX_PER_HOUR`, default 20/h → `RATE_LIMITED`) and sign-in limited per client address across accounts (`SIGN_IN_MAX_PER_IP`, default 30 per 15 min), besides the 5 failures per account + IP of doc 02 §2.8 | Open sign-up and password spraying can be scripted (identity-and-access-03) | ADR-004 |
| A11 | [added] | Two-step sign-in hardening: each TOTP is accepted once (replay refused for 90 s), "trust this device" is never honoured, `MFA_MAX_FAILURES` (10) wrong codes in a row lock the second step for `MFA_LOCKOUT_MINUTES` (15), and platform-role holders are held to the owner/admin rule | NIST SP 800-63B §5.1.4.2 / §5.2.2; spec AC6 "every sign-in asks"; ADR-004 lists platform roles (identity-and-access-06) | ADR-004 |
| A12 | [added] | Demo accounts (all memberships in the demo organisation, revoked ones included) are refused with `FORBIDDEN` not only for password changes (ADR-021) but also for enrolling two-step sign-in, profile changes and listing or ending other sessions; the account page shows and ends only the visitor's own session; no reset code is ever sent to one; the one-click sign-in opens an account only in its seeded state (verified, no second factor, no platform role, active demo membership, nothing outside the demo) and is limited per client address like sign-in; `platform:grant` refuses demo accounts | Every visitor shares these accounts: one visitor must not lock the others out, see their devices and addresses, or turn a password-less account into a privileged one (identity-and-access-10, KD9) | ADR-017, ADR-021 |
| A13 | [added] | A resident has at most one live bed hold at a time (`RESIDENT_HAS_HOLD`); a resident with a stay may still hold the target of a transfer. The bed hold length is the property's `hold_hours` policy, overridable per hold (1–720 h): there is no `HOLD_HOURS` environment variable | PRD transfer journey ("reserve target"); doc 02 §2.8 ("48 h default, per property") (allocation-and-check-in) | ADR-007 |
| A70 | [added] | Tickets: a fixed list of categories, a "where" note (≤ 200 characters), `TICKET_MAX_PHOTOS` (3) photos per ticket and `TICKET_REOPEN_DAYS` (7) days to reopen after resolve or close | The PRD names a category and an attachment restriction without values (F12.1, F12.2) | — |
| A71 | [added] | A maintenance member who raises a ticket is its assignee (status `assigned`, team Maintenance) | It appears in their own work (F14 AC) | — |
| A72 | [added] | Closing an unresolved ticket needs a reason (duplicate, not reproducible, withdrawn); closing one that was resolved needs none | Triage must be able to clear duplicates without a fake resolution (F12.1) | — |
| A73 | [added] | Every note on a ticket's timeline is visible to the resident it concerns; there are no internal notes | Keeps the closure history one story (F12.2) | — |
| A74 | [added] | Emergency routing = one email per distinct active owner, admin and warden of the property plus the assignee, as one outbox job per recipient written in the ticket's transaction and sent by the job runner (billing-01, closes KD70), with an `emergency_routed` event in the same transaction; the first place in the queue; no WhatsApp or SMS | "Emergency issues route immediately" (F12.2); the outbox arrives with feature 5 (KD70) | ADR-010 |
| A75 | [added] | Responsible team = the assignee's role at assignment (Maintenance or Warden), shown with their name; there is no team entity | "Show the responsible team" (F12.2) | — |
| A76 | [added] | Restricted attachments = JPEG, PNG and WebP only, the residents' size cap and magic-number check, private download through `/api/ticket-photos/:id`, never deleted | "Attachments restricted" (F12.2) | ADR-011 |
| A77 | [added] | Tasks are limited to create, reassign, done and cancel; overdue (open and due before today in the property's time zone) is computed, not stored; a task's ticket is in the task's property | "Assign tasks" (F14.1) | — |
| A78 | [added] | Closure history is immutable = append-only `ticket_events` (database-enforced: no UPDATE, DELETE or TRUNCATE for `app_rw`, plus a trigger) and no ticket is ever deleted | F12.2 | — |
| A79 | [added] | A resident of a read-only organisation can't raise a complaint (`ORG_READ_ONLY`); reading tickets, tasks and photos still works; a support operator under a grant sees neither | F17.3 least privilege: ticket text is resident-written | — |
| A80 | [added] | A cycle run bills in advance: each stay up to the end of its own period that contains the run's period start; days missed by an earlier run catch up; a completed run can run again as a pass that bills only what is missing; any billing-day date up to the next period start can be run | PRD "generate cycle → review → notify → pay"; "re-running a cycle creates no duplicates" (F7) | ADR-008 |
| A81 | [added] | One live cycle invoice per organisation, **property**, resident and period start (doc 04's key had no property) | A cross-property transfer puts a resident in two properties in one period | ADR-008 |
| A82 | [added] | Stay credits: when a transfer ended a stay inside a period already invoiced, a system `stay_credit` adjustment credits the days after the end, mirroring each billed line pro rata, with no approval | "Transfer preserves past billing; totals reconcile" (F3, F7 AC) | — |
| A83 | [added] | A deposit invoice per stay chain, issued with the stay's first cycle invoice, not again on a transfer; it posts to `deposit_liability`, never revenue | F6.1, F11.3 | — |
| A84 | [added] | Stay charges are recurring monthly amounts with effective dates, prorated like rent and following a transfer; discounts and concessions on one invoice are capped at its rent, proration, fee and extra lines, cut from the last negative lines and marked capped | F7.2; P33 | — |
| A85 | [added] | Adjustments and voids use maker-checker at `APPROVAL_THRESHOLD_PAISE` (default ₹25,000): below it the requester's confirmation applies it, at or above it a second `billing.adjust` holder approves; the adjusted total never goes below 0 (`ADJUSTMENT_EXCEEDS_TOTAL`); system credits and late fees need no approval | ADR-006, A6 | — |
| A86 | [added] | The late fee is a flat property amount, once per cycle invoice, applied by a job at the start of `due_date + grace_days + 1` in the property's time zone as an adjustment when the amount due is above 0 | "Flat late fee after N grace days, once per invoice" (F7.2) | ADR-010 |
| A87 | [added] | The cycle start month (1–12, default January) anchors quarterly, semester and annual periods; it lives in `billing_settings` | "6-month cycle with a configurable start month" (F7.1) | — |
| A88 | [added] | Invoice numbers `INV-000001` are gap-free per organisation across every kind; the invoice PDF is rendered once from the snapshot, stored privately and served through a 60 s presigned URL, a void invoice with its own VOID-marked PDF; amounts are written "Rs." | F7.3; ADR-011, ADR-016 | — |
| A89 | [added] | Background jobs are tenant rows run by a runner that walks organisations, started by a bounded in-request kick and a scheduled `POST /api/jobs/run`; delivery is at least once with backoff and `dead` jobs; an unregistered job type waits | ADR-010 refined by ADR-023 | ADR-023 |
| A90 | [added] | "Target property/role" (F13.1) = the audience rule: staff by role and property-scope overlap; residents with a portal account, not checked out, by their active stay's property else their preferred property; distinct users, the publisher included | FR-13 names no rule; a resident's property is the stay's, as the residents spec says | — |
| A91 | [added] | "In-app/email/WhatsApp notices and delivery status" (F13.2) = in-app (essential) plus email (SES) with one delivery row per recipient and in-app read counts; WhatsApp and SMS are out (TD10); "delivery failure visible" = the failure table with reason, attempts and retry | doc 01 §1.4 channel list is data | — |
| A92 | [added] | "Consent and preference handling" (F13.3) = an essential/optional catalogue: announcement email is on by default with opt-out, every change audited as the consent record, urgent email and system mail can't be turned off | DPDP-style consent record without an extra consent table | — |
| A93 | [added] | "Retry deduplication" (F13.3) = the publish idempotency key (ADR-008), unique dedup keys on notifications and deliveries (doc 04 §4.2.8) and the leased `SKIP LOCKED` claim | One intended event, one notice | ADR-008 |
| A94 | [added] | "No confidential data in previews" (F13.3) = there is no push channel, so previews are inbox rows and email subjects: titles and subjects carry no personal data, ticket notices use fixed sentences, and the form warns the publisher | No push channel in Phase 1 | — |
| A95 | [added] | Limits: `ANNOUNCEMENT_MAX_RECIPIENTS` (20,000), `ANNOUNCEMENTS_PER_DAY` (20 per organisation), title 120 and body 5,000 plain-text characters; announcements are immutable (no edit or withdraw, TD91); read counts per announcement | Bounds a compromised publisher and the largest audience (doc 02 §2.7) | — |
| A96 | [added] | In-app notices for ticket changes (assigned, resolved, staff close, resident reopen), in the ticket's transaction with fixed sentences and a dedup key per ticket event | The maintenance spec deferred routine ticket notices to this feature | — |
| A97 | [added] | Announcement email is sent by request in batches of `ANNOUNCEMENT_EMAIL_BATCH` from the announcement page until the outbox exists (KD90); the full send, unlike the in-app copy, is not part of the publish request | Mail is paced at 10/s (doc 02 §2.7); requests end at 60 s; `after()` is best-effort (doc 05 §5.6) | ADR-010 |
| A100 | [added] | The organisation export is one `.zip` named `<slug>-export-<YYYY-MM-DD>.zip` with `manifest.json` (format version 1) and one CSV per registered table (RFC 4180, UTF-8 with a BOM, ISO 8601 UTC timestamps, money as integer paise, formula-leading cells prefixed with `'`); documents are listed, never included, and storage keys, token hashes and idempotency keys are left out | PRD FR-17 "organisation export" and §13 portability give no format | ADR-016 (amendment), ADR-024 |
| A101 | [added] | The export runs in the request within limits: at most `ORG_EXPORT_MAX_ROWS` rows (`TOO_MANY_ROWS`, contact support), `ORG_EXPORT_BUDGET_SECONDS` of work, `ORG_EXPORT_MAX_PER_DAY` requests in 24 h, one running export per organisation, a finished archive downloadable for `ORG_EXPORT_KEEP_DAYS` days; the owner only | Keeps the track independent of the job runner (TD100); an incomplete archive is worse than none | ADR-024 |
| A102 | [added] | Account closure: the owner closes the organisation by typing its slug; it is read-only for the owner and residents, invisible to every other staff member and to support, and the owner can reopen it until `CLOSURE_RETENTION_DAYS` (30) have passed; pending invitations and support grants are revoked and stay revoked | PRD FR-17 "account closure" and §13 "documented account closure" give no rules | ADR-024 |
| A103 | [added] | Purge after the retention window, started by a platform admin: stored files are deleted, personal columns are anonymised through the export registry, memberships are revoked and the slug is freed; append-only records (`audit_log`, `ticket_events`) and statutory ones are retained | PRD §13 privacy: retention schedules and deletion workflows; invariants 2, 3 and 6 forbid deleting ledger, invoice and audit rows | ADR-024 |
| A104 | [added] | The demo organisation can be neither closed nor purged (`FORBIDDEN`) | Evaluators use it (ADR-017) | ADR-017 |
| A105 | [added] | `org.export` and `org.close` are owner permissions classified **read**: they work while the organisation is read-only or closed, and never in a support context | F17.3: a lapsed organisation can still export; reopening must work while closed | — |
| A110 | [added] | Advance credit is applied automatically when an invoice is issued for the resident in the property (a cycle run, an ad-hoc or a deposit invoice) and when credit is released; the oldest payment's credit goes first, to the oldest due invoice first; credit never crosses properties | Residents who prepay expect the next invoice to show paid; dues stay exact either way | ADR-006 |
| A111 | [added] | When a credit, a negative adjustment, a stay credit or a voided late fee lowers a paid invoice below what is allocated, the excess allocation is released (newest first) back to advance credit and applied again at once; allocations are never deleted | Keeps "Σ allocations ≤ total" without refusing system credits | invariant 4 |
| A112 | [added] | A resident can report a payment made another way with a proof file (a payment claim); staff accept or reject it, and at most `PAYMENT_CLAIMS_MAX_PENDING` (3) claims wait per resident (`TOO_MANY_CLAIMS`) | PRD FR-08 "payment-proof review" | — |
| A113 | [added] | One live online payment per resident: a new start supersedes the old one (`SUPERSEDED`); an abandoned one is failed by a job at `expires_at` plus 5 minutes; a later verified success is still recorded (late capture) | Avoids two open checkouts paying the same dues, and pending rows piling up; the provider's confirmation always wins | ADR-025 |
| A114 | [added] | The simulated checkout is the app's own hosted page with Pay, Fail and "Pay and send twice"; it signs an event and hands it to the same webhook handler (refines A4) | Evaluators can see the whole signed-webhook flow without a merchant account | ADR-009, ADR-025 |
| A115 | [added] | A webhook for an unknown organisation, a purged one or a payment that isn't the organisation's is answered 200 `ignored` and stored nowhere; stored events keep parsed fields and a body hash, never the raw payload | Provider payloads carry the payer's email and phone; ADR-005 forbids a global tenant-keyed table | ADR-005, ADR-025 |
| A116 | [added] | Provider settlements are fetched by hand over at most 31 days and stored only when they belong to the organisation; matching is automatic (same gross) or manual, a match posts the fee as a `provider_fee` ledger transaction, and a manual match confirms a payment whose webhook was lost | One shared test account serves every tenant; the PRD asks for matching and gross-and-net reconciliation | ADR-025 |
| A117 | [added] | The reconciliation page has seven lists, each with a tile of the same count: unsettled online payments, settlements with no payment, net mismatches, provider events with an error, claims to review, advance credit and possible duplicates | PRD F9 AC "unmatched money is flagged" | — |
| A118 | [added] | Receipt numbers are `RCT-000001`, gap-free per organisation, given only when a payment succeeds; the receipt PDF is rendered once from the payment's snapshot and stored privately, and a reversed payment has its own REVERSED PDF | Same pattern as invoices (P34, ADR-011, ADR-016) | ADR-016 |
| A119 | [added] | A resident with a portal account gets an in-app notice (essential kind `payment`) when a payment is received, reviewed or reversed; email waits for communications part 2 | Notifications of money are essential, mail needs the outbox | — |
| A120 | [added] | `checkout.view`: a read permission for notices, settlements and evidence (owner, admin, warden, accountant; a resident for their own), also in `SUPPORT_VIEW_PERMISSIONS` | `checkout.manage` is a write: a read-only organisation would lose sight of its notices, and accountants approve without holding it | — |
| A121 | [added] | A settlement is approved only after the physical exit; the exit never waits for the settlement (`SETTLEMENT_PENDING` is dropped). Deductions and the dues offset post to the ledger at approval, the refund separately (confirmed by the human, 2026-12-07) | Final credits and invoices exist only once the stay has ended; an R = 0 settlement has no refund to carry its postings | ADR-028 |
| A122 | [added] | An exit needs an active notice; staff record one on the resident's behalf with a reason | Every checkout keeps one timestamped origin and audit trail | — |
| A123 | [added] | The refund equals the refundable balance, once per settlement; more is `REFUND_EXCEEDS_BALANCE`, less is `VALIDATION_FAILED` | "At most one refund per settlement" leaves no way to pay a remainder | ADR-028 |
| A124 | [added] | A credit due (dues below zero, typically a stay credit after an early exit) is refunded with the deposit | Billing in advance makes it the common case for an early exit | ADR-028 |
| A125 | [added] | A notice shortfall deduction is suggested (monthly rate × shortfall days / days of the monthly period), never applied automatically | PRD FR-27 "no automatic deductions without approval" | — |
| A126 | [added] | A deduction may carry an evidence file (JPEG, PNG, WebP or PDF; at most 20 per settlement); a resident sees evidence only once the settlement is submitted | "itemised, evidenced" (GLOSSARY) | — |
| A127 | [added] | A resident may dispute a settlement that waits for approval; staff must answer before resubmitting, and a disputed settlement cannot be approved | PRD checkout journey: disputed deductions are not silently finalised | — |
| A128 | [added] | Checkout notifications (`checkout_update`): in-app only, essential, a fixed sentence without amounts, on submit, approval and refund | F13.3 forbids personal data in titles | — |
| A129 | [added] | A resident with an active notice cannot be transferred; withdraw the notice first | A notice belongs to one stay | — |
| A150 | [added] | Dues reminder stages (F13.2): `DUES_REMINDER_OFFSETS` (`-3,0,3`), days relative to the invoice's due date in its property's time zone; a daily sweep sends only the current stage (the largest offset whose day has come), and only within `DUES_REMINDER_CATCH_UP_DAYS` (2) of its day, so an outage never causes a burst of old reminders and "due soon" never follows "overdue"; "configurable" (doc 05 §5.11) means by the platform operator | FR-13 says "schedule dues reminders" without a schedule | ADR-026 |
| A151 | [added] | Reminder recipient and channels: the invoice's resident when their record has a portal account (any resident status, `checked_out` included); in-app is essential, email is optional and on by default; the text carries the invoice number, due date, property and a link, never an amount, name, phone or address | doc 05 §5.11 and F13.3: details after sign-in; no address is used without the portal consent | — |
| A152 | [added] | "Stopped once paid": no reminder is written, and a queued one is skipped (`NOT_DUE`), when the invoice is void, not `issued`/`partially_paid`, or its amount due is 0 or less, read only through billing's `amountDue`, so payments (feature 6) stop reminders with no change here | F13 AC "one scheduled reminder per intended event"; billing owns the amount | — |
| A153 | [added] | Automatic retry of email: only `MAIL_UNAVAILABLE` failures, up to `MAIL_MAX_ATTEMPTS`, after `min(2^attempts, 60)` minutes from the last attempt (attempts at 0, 2, 6, 14 and 30 minutes); rejections need a person. Residual (closes KD90): a crash between SES accepting a message and the commit sends it again, at least once per batch of `MAIL_DISPATCH_BATCH` | Temporary outages must not need a person; ADR-023 is at least once | ADR-023 |
| A154 | [added] | Scheduled announcements: `publishAt` 5 minutes to `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` (30) ahead; the audience is counted when it is sent and the scheduler's authority is checked again; a waiting one counts toward `ANNOUNCEMENTS_PER_DAY`; cancel until then, no edit (TD151) | F13.1 lists no schedule; a warden writes tonight for 7 am | — |
| A155 | [added] | Bounces: delivery-log mail is tagged with ids; SES events arrive through SNS at `POST /api/mail/events`, verified by signature and topic; a permanent bounce or a complaint marks a `sent` delivery `bounced` (never retried); no automatic opt-out on a complaint (closes TD92) | A hard bounce looked like a success | ADR-027 |
| A130 | [added] | The command centre is the metrics part of the Overview page; each metric's list is under a new Reports section | PRD FR-16 "too many screens"; PRD §11 shell | — |
| A131 | [added] | Arrivals look `DASHBOARD_WINDOW_DAYS` (7) days ahead, today included; a start date before today is a late arrival and still counts | A late arrival needs action | — |
| A132 | [added] | Overdue means past the due date with an amount due above 0; the late-fee grace days only delay the fee | GLOSSARY "Dues"; billing A86 | — |
| A133 | [added] | Each metric needs `report.operations` plus its data's read permission (warden no dues, accountant no tickets); no permission matrix change | PRD §7: warden has no unrestricted finance | — |
| A134 | [added] | Expenses use a fixed list of eight categories and five payment modes; `expense_categories` is not built | No settings screen needed; stable report grouping | — |
| A135 | [added] | An expense is voided with a reason, never edited; it has at most one receipt, set once; a database trigger enforces it | F11 "important changes are auditable" | — |
| A136 | [added] | Report exports are jobs; only the requester downloads, for `EXPORT_KEEP_DAYS` (7), while still holding the report's permissions and scope | N6 data minimisation; doc 02 §2.9 | ADR-023 |
| A137 | [added] | A PDF export holds at most `EXPORT_PDF_MAX_ROWS` (2,000) rows; CSV and Excel up to `EXPORT_MAX_ROWS` | React-PDF renders in memory | ADR-016 |
| A138 | [added] | Finance report definitions: a ledger transaction's date is the day it was written, in its property's time zone; its property is its source's (invoice, payment, settlement, a provider settlement's matched payment), else the resident's latest stay's; income never includes a deposit posting or an `opening_balance` transaction (or its reversal); cash never includes a payment of method `opening_balance`; a payment is split by its live allocations (for a reversed payment, the ones the reversal released): deposit invoices are deposits, other invoices rent and fees, the rest advance credit | PRD F11, F11.3 | — |
| A139 | [added] | The finance report covers at most 366 days, counts archived properties in the caller's scope, shows provider fees as their own expense line, and its export holds one row per figure (section, line, amount), the same rows the page shows | PRD F11 "export with filters" | — |
| A160 | [added] | Imports are per property and per kind (`inventory`, `residents`, `opening_balances`; `occupancy` in part 2); properties themselves are created in the app because they carry policies (TD160) | PRD FR-05 lists templates for rooms, residents and balances without saying where a property comes from | — |
| A161 | [added] | An opening balance is an invoice of kind `opening_balance` with one line, its own gap-free number, a snapshot carrying the provenance and a ledger transaction of type `opening_balance` (receivable +amount, revenue_rent −amount); payments allocate to it like any invoice and revenue reports exclude the ledger type | PRD FR-05 "opening balance provenance required"; payments allocate to invoices, so dues stay payable | ADR-006 |
| A162 | [added] | Balance confirmation (F5.4) = the person types the count and total from the old system and the commit refuses a different figure (`TOTALS_MISMATCH`); a batch needs a cutover date, a source and a note | PRD "imported totals match approved source" | — |
| A163 | [added] | A batch can be cancelled before it commits (its file is deleted and the same file may be uploaded again); a committed batch's file is deleted at once and its hash stays, so a repeat is still recognised | PRD "repeat batch idempotent" | ADR-008 |
| A164 | [added] | Part 2 (after payments): `occupancy` checks a resident in from a cutover date, bills from the cutover and records deposits already held and advances as opening payments | PRD FR-05 balance import | — |
| A190 | [added] | The product is named Jostel in every user-facing place; the repo, package, database and env names keep the old name | brand-jostel AC1 | — |
| A191 | [added] | Logo: a doorway with a J whose terminal is a brass ball; the tab icon is `src/app/icon.svg` | brand-jostel AC2 | — |
| A192 | [added] | A second typeface (Instrument Serif, `font-display`) is used only for the wordmark and large landing type | brand-jostel AC3 | — |
| A193 | [added] | Brass is a fine-detail colour (rules, terminal, small figures), never a fill behind text | brand-jostel AC4 | — |
| A194 | [added] | Frosted glass is used in exactly three places: the landing header, the hero card and the auth form panel | brand-jostel AC5, AC7, AC9 | — |
| A195 | [added] | Sign out is a visible button at the top right of the staff and portal headers | brand-jostel AC8 | — |
| A140 | [added] | The portal's Home shows a dues card using the same figure as Payments (`getOwnPayments`), only for a current resident with a stay; the Payments page lists open invoices with "Overdue" as text and links to All invoices, Receipts and Statement | PRD F15.1 dues, receipts | — |
| A141 | [added] | `/portal/receipts` lists the resident's succeeded payments that have a receipt number, newest first, 20 a page, with the paid invoice numbers; downloads use payments' receipt route | PRD F15.1 receipts | — |
| A165 | [added] | The `occupancy` import issues the stay's deposit invoice only when a deposit is already paid, and records the payment with method `opening_balance` (migration 0077 widens the payments method check): ledger `cash_clearing`/`receivable` as any payment, no notice; a negative opening balance is an unallocated `opening_balance` payment (credit) needing no stay | PRD FR-05 deposits and advances | — |
| A170 | [added] | The demo is reset every night by rotation (ledger, invoice and audit rows are never deleted): the demo organisation is retired under `demo-hostels-retired-<YYYYMMDD>` (memberships revoked, subscription closed, audited `demo.retired`), demo sessions and captured demo mail are removed, a fresh one is seeded under the demo slug, and a retired one is purged `DEMO_RETIRED_KEEP_DAYS` after its reset. Only a demo organisation under a retired slug can be purged this way; the live demo never is (A104). A second reset the same day does nothing. |
| A171 | [added] | The live end-to-end suite acts only as the demo roles (at most six demo sign-ins a run), writes only in the demo organisation, never signs up and never sends real mail. |
| A172 | [added] | Dues reminders on WhatsApp and SMS without a provider (review-round-1 AC11): the resident page offers holders of `ledger.view` two links (`wa.me`, `sms:`) that open the app with the message written; the member of staff sends it from their own number. The product sends nothing and records nothing; automatic sending on these channels stays out (TD10). |
