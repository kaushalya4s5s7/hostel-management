# 5. Deep Dives: the hard problems

Format per problem: **problem → options (gains / cost / verdict) → choice → why → upgrade
path.** Races are named explicitly. The evidence behind each choice is in
`docs/research/07-research-landscape.md`. Numbers come from doc 02.

---

## 5.1 No double allocation of a bed (F3, ADR-007)

**Problem.** Two staff members assign the last vacant bed at the same moment, or one transfers a
resident into a bed while another assigns it. PRD KPI: *zero double allocation* (§15). Holds
must expire without a cron job being correct (P39).

| Option | Gains | Cost | Verdict |
|---|---|---|---|
| Read "is it free?" then insert | Simple | **Race**: both read free, both insert | ✗ |
| `SELECT … FOR UPDATE` on the bed row, then check + insert | Correct if every path takes the lock | The invariant lives in code; one forgotten path breaks it | ✗ alone |
| Optimistic version column on the bed | No blocking | Retries everywhere; still a code-level invariant | ✗ |
| Advisory lock per bed | Correct | Same as above, plus lock bookkeeping | ✗ |
| **Exclusion constraint on `(bed_id, period)` for active stays** | **The database rejects any overlap, from any code path**, with date ranges native | Needs `btree_gist`; range modelling | ✅ |

**Choice.** `stays.period daterange [start, end)` with
`EXCLUDE USING gist (bed_id WITH =, period WITH &&) WHERE (status = 'active')`, plus the same
constraint per resident for stays. The allocation transaction also locks the bed row (`FOR
UPDATE`) to check `condition = 'ready'`, so a block and an assignment can't interleave.

**Holds.** A hold is a stay row with `kind = 'hold'` and `hold_expires_at`. Readers treat a hold
whose `hold_expires_at ≤ now()` as vacant. Writers, in the same transaction and under the bed
lock, first mark such holds `expired`, then insert. No scheduler is needed for correctness; a
daily job only tidies the rows.

**Race walk-through.** T1 and T2 both insert an active stay on bed B for overlapping
periods. Postgres checks the exclusion constraint at insert: whichever commits first wins, and
the other gets `23P01 exclusion_violation`, which maps to `409 BED_UNAVAILABLE`. A
concurrency test runs N parallel transactions against one bed and asserts exactly one success.

**Upgrade path.** None needed for correctness. At very high contention (a hostel opening day
with dozens of simultaneous assignments), add a short queue per property in the UI. The
constraint stays the authority.

---

## 5.2 Billing cycles, proration and rounding (F7, ADR-006)

**Problem.** Generate the right invoice for every active stay, once per period, with
prorations for mid-period joins, transfers and exits, plus discounts, concessions and late
fees. A re-run must create no duplicates (F7 AC).

### 5.2.1 Period alignment
| Option | Gains | Cost | Verdict |
|---|---|---|---|
| Anniversary billing (each resident from their own start date) | Fair per resident | N different due dates per property; hard to run and remind; dashboards fragment | ✗ |
| **Fixed property billing day** (`billing_day`, 1–28) with a prorated first period | One run per property per period; matches how PGs collect rent (fixed date each month) | First and last invoices are prorated | ✅ |

Cycles: monthly, quarterly (3 months), semester (6 months, configurable start month, doc 01
§1.4), annual. The billing period of a stay = cycle boundaries anchored at the property's
`billing_day`.

### 5.2.2 Proration
| Option | Example (₹9,000/month, joins the 21st of a 30-day period) | Verdict |
|---|---|---|
| Fixed 30-day month | 9000 × 10/30 = 3000.00 | ✗ wrong for 28/31-day months |
| **Actual days in the period** | 9000 × 10/30 = 3000.00 (and × 11/31 in a 31-day period) | ✅ exact, explainable on the invoice ("10 of 30 days") |
| Whole month or nothing | 9000 or 0 | ✗ unfair, disputes |

`amount = round_half_up(monthly_rate_paise × overlap_days / period_days)`, using integer
arithmetic (`(a × b × 2 + c) / (2 × c)`), never floats. For quarterly, semester and annual
cycles, `rate = monthly_rate × months` and days are counted over the whole period.

**Transfers mid-period.** Each stay is billed for its own overlap with the period at its own
snapshot rate, so the two lines sum exactly. A test pins *"₹9,000 bed for 10 days + ₹12,000
bed for 20 days in a 30-day period = 3,000 + 8,000 = 11,000"*.

**Changes after the period was already invoiced** (rent is billed in advance). A transfer,
rate change or early exit after the cycle invoice was issued produces an **adjustment**: a
credit line for the remaining days at the **last billed** rate and a debit line at the new
rate (doc 07 §7.8). The issued invoice is never edited.

### 5.2.3 Discounts, concessions, late fees
- Discounts/concessions are negative lines from `stay_charges`, computed on the prorated rent,
  and capped so an invoice total is never < 0.
- Late fee: once per invoice, flat `late_fee_paise`, when `today > due_date + grace_days` and
  the invoice is still open. A daily job adds one `late_fee` adjustment line, guarded by
  `late_fee_applied_at` (idempotent).
- **Rounding policy:** half up at **line** level; invoice total = Σ lines (doc 01 §1.4).

### 5.2.4 Idempotent generation
`UNIQUE(org_id, resident_id, period_start) WHERE kind = 'cycle' AND status <> 'void'` plus
`INSERT … ON CONFLICT DO NOTHING`. A re-run, an overlapping chunk or a retried job produces
zero duplicates. Issued invoices are immutable (trigger); a correction is an **adjustment**
(a separate invoice/line with its own ledger entry), so history is never rewritten (P34).

**Upgrade path.** Usage-based charges (electricity meters, FR-24) plug in as additional line
sources in Phase 2. Tax (GST) lines are added as a line kind when an operator needs tax invoices.

---

## 5.3 Ledger, allocation of payments, deposits (F8, F9, F10, F11, ADR-006)

| Option | Gains | Cost | Verdict |
|---|---|---|---|
| Mutable `balance` column on the resident | Fast read | Drifts, no history, disputes unanswerable | ✗ |
| Single-entry append-only entries per resident with typed accounts | Balance = Σ entries; corrections are reversals | "Deposit ≠ revenue" and "refund ≤ refundable" stay conventions, unchecked | ✗ (changed after doc 07 §7.2) |
| **Double-entry: transactions whose entries sum to zero across accounts** | Every money event balanced and checkable by the DB; deposit liability and revenue can't mix; refund cap is a balance invariant; ready for accounting export (FR-32/35) | One extra table (`ledger_transactions`) and a posting table per event (doc 04 §4.2.6) | ✅ |

**Allocation of payments to invoices.**
| Option | Verdict |
|---|---|
| **Oldest due first (FIFO), automatic** | ✅ What residents and accountants expect; it keeps late fees from piling on old invoices |
| Proportional across open invoices | ✗ confusing |
| Manual every time | ✗ slow; allowed as an override with `billing.adjust` |

Excess money becomes an **advance credit** (a negative receivable not allocated to an invoice)
and is auto-applied to the next invoice when it's issued.

**Deposits.** The deposit charge credits `deposit_liability`, never a revenue account
(F11.3). Settlement debits `deposit_liability` (deductions → `revenue_deductions`, dues
offset → `receivable`, refund → `cash_clearing`), and the deposit-liability balance may never
go positive, so over-refunding is impossible. The PRD example is a literal test:
deposit 10000 − 2000 deductions → refundable 8000 (F10 AC).

**Immutability enforcement.** A `BEFORE UPDATE OR DELETE` trigger on `ledger_entries` (and on
`audit_log`, `ticket_events`, issued invoices) raises an error, so even a buggy service can't
rewrite history. Tests assert the trigger fires.

---

## 5.4 Payment confirmation, webhooks, reconciliation (F8, F9, ADR-009)

| Option for "is this payment real?" | Verdict |
|---|---|
| Browser redirect `?status=success` | ✗ forgeable (F8.3 forbids it) |
| Resident uploads a screenshot | ✗ not proof (F8.3); allowed only as an offline proof that staff review (F8.2) |
| **Signed provider webhook, verified server-side** | ✅ |
| Server polls the provider for the order status | ✅ as a **fallback** for orders stuck `pending` > 30 min (a reconciliation job) |

**Webhook processing.**
1. Verify the HMAC signature over the raw body (constant-time compare); bad → 401.
2. `INSERT payment_events(provider, event_id) ON CONFLICT DO NOTHING`; a duplicate → 200 no-op.
3. In one transaction, lock the payment by `provider_order_id` and apply the **state machine**:
   `pending → succeeded | failed`, `succeeded → reversed`. **Out-of-order events can't
   regress state** (a late `failed` after `succeeded` is recorded and ignored).
4. On success: allocations + ledger + receipt + outbox. Respond 200 fast.

**Amount check.** The paid amount must equal the order amount; a mismatch → `failed`, flagged
for reconciliation.

**Reconciliation (F9.2).** Provider settlement rows (gross, fee, net) are matched to payments
by `provider_payment_id`. Unmatched on either side, or a gross/net mismatch, appears in the
reconciliation view (F9 AC: "unmatched money flagged"). The simulated provider produces
settlement files too, so the flow can be demonstrated.

**Upgrade path.** Live Razorpay keys (configuration only); refunds through the provider API
(another adapter method).

---

## 5.5 Tenant isolation and authorisation (N4, N5, ADR-005)

| Isolation option | Gains | Cost | Verdict |
|---|---|---|---|
| **Shared schema + `org_id`, scoped data layer** | One DB, simple ops, tenant-first indexes | Relies on code discipline, so it needs tests + one choke point | ✅ |
| **+ Postgres row-level security (RLS)** | Defence in depth: a missing filter in code returns nothing | Per-request transaction + transaction-local `set_config` (safe with pooling); org-by-org sweepers | ✅ **Phase 1** (grilling Q3) |
| Schema per tenant | Strong isolation | Migrations × N tenants; connection explosion | ✗ |
| Database per tenant | Strongest | Cost and ops at 1,000 tenants | ✗ (enterprise option later) |

| Authorisation option | Verdict |
|---|---|
| **Static role → permission matrix + property scope + ownership (RBAC with scopes)** | ✅ Matches PRD §7 exactly; testable as a generated matrix |
| Policy engine (OPA/Cedar, ABAC) | ✗ for Phase 1: an extra runtime for rules that fit in a table; upgrade path for the enterprise report builder (FR-37) |
| Relationship-based (Zanzibar-style) | ✗ now; guardian ↔ child links (FR-22) will be a relation table checked by the same `authorize()` |

**Mechanics.**
- `getCtx()` builds `{userId, orgId, role, propertyIds | ALL}` from the session + URL.
- Every service query goes through `scoped(ctx)`, which injects `org_id = ctx.orgId` and, for
  property tables, `property_id = ANY(ctx.propertyIds)`.
- `authorize(ctx, perm, resource)` checks the matrix, then ownership for `◐` permissions
  (resident ⇢ `residents.user_id = ctx.userId`, maintenance ⇢ `assignee = membership`).
- Foreign ids → 404. An architecture rule forbids importing the raw DB client outside
  `src/server/db` and services.
- **RLS (layer 2).** `withTenant(ctx, fn)` wraps the request's queries in one transaction whose
  first statement is `set_config('app.org_id', ctx.orgId, true)`. Policies compare `org_id`
  with that setting; missing setting → no rows. Transaction-local scope is what makes it safe
  on pooled serverless connections: the value disappears at commit/rollback. No runtime role
  has `BYPASSRLS`; jobs, sweepers, webhooks and platform staff all set one org at a time.
  RLS covers the org boundary; property scope and ownership remain in `scoped()`/`authorize()`.

**Tests.** A generator enumerates every server action × role × {own scope, other property,
other org} and asserts allowed / `FORBIDDEN` / `NOT_FOUND`. A revoked membership's next request
→ `UNAUTHENTICATED` (sessions deleted, F14.2). RLS tests run as `app_rw` with layer 1 bypassed
(raw SQL): no setting → 0 rows; foreign org → 0 rows and `WITH CHECK` rejects writes; a
catalogue test asserts every `org_id` table has RLS enabled and forced.

---

## 5.6 Background jobs and side effects on serverless (ADR-010)

**Problem.** Cycle runs (~51 s unchunked for the largest org), imports, exports, reminders and
emails can't run inside a 60 s request, must survive crashes, and must never send an email for
a transaction that rolled back.

| Option | Gains | Cost | Verdict |
|---|---|---|---|
| Do it inside the request | Simple | Timeouts; partial work; duplicate side effects on retry | ✗ |
| Fire-and-forget after the response | Simple | Lost on crash; Amplify doesn't document `after()` support | ✗ |
| SQS + Lambda workers | Durable, scalable | More infrastructure, IAM, deploy pipeline for a second runtime | ✗ now; **Stage 1** behind the `JobRunner` seam |
| **Postgres job table + `FOR UPDATE SKIP LOCKED` + scheduler-triggered runner** | Transactional enqueue (the outbox comes free), no new infrastructure, retries/backoff in SQL | Throughput bounded by DB (thousands of jobs/min, far above need) | ✅ |

**Outbox rule.** Business transactions insert `jobs`/`notifications` rows; nothing external is
called inside a transaction. The runner (EventBridge Scheduler every 5 min → a small Lambda that POSTs to `/api/jobs/run`,
plus a kick after enqueueing actions) claims jobs under a lease, so overlapping calls are safe, runs each handler idempotently (dedup keys, unique constraints) for ≤ 40 s
total, then backs off and retries failures up to 5 times, after which the job is `dead` and
visible in the admin view.

**Upgrade path (trigger: queued jobs older than 10 min, or a runner call hitting its 40 s
budget three times in a row).** An SQS queue + Lambda consumer implements the same `JobRunner`
interface; handlers are unchanged.

---

## 5.7 Private documents (F4, F11, F12, F15, ADR-011)

| Option | Verdict |
|---|---|
| Upload through a server action | ✗ 6 MB limit, wastes compute, doubles transfer |
| Public bucket with unguessable keys | ✗ an unguessable URL is not access control |
| Presigned PUT | ✗ can't enforce a size range |
| **Presigned POST (policy: `content-length-range` ≤ 5 MB, content type, exact key; 5 min) → confirm (HEAD + magic bytes) → row `uploaded`; downloads via `authorize()` → 60 s presigned GET with `attachment` + `nosniff`** | ✅ |

- Allowed types: PDF, JPEG, PNG, WebP; ≤ 5 MB (doc 02 §2.6). The confirm step re-checks the
  object's size and type and reads the first bytes to verify the magic number.
- Keys `org/<orgId>/<uuid>`: opaque (P7), tenant-prefixed for lifecycle rules.
- Bucket: Block Public Access, SSE-S3 (or KMS), versioning on, lifecycle rule to expire
  unconfirmed uploads after 1 day.
- Post-checkout access (F15.2): the resident's own documents stay downloadable for
  `checkout_retention_days`, then only staff can access them.

---

## 5.8 Authentication and sessions (N3, ADR-004)

| Option | Gains | Cost | Verdict |
|---|---|---|---|
| **Better Auth, DB sessions** | Revocation by deleting rows (F14.2); 2FA (TOTP), email OTP, rate limiting built in; runs inside Next.js; our DB | Library maturity is younger than Auth.js | ✅ |
| Auth.js | Mature | JWT-first (revocation needs extra work); 2FA not built in | ✗ |
| Amazon Cognito | Managed, AWS-native | Hosted UI/SDK complexity; demo accounts and org roles awkward; vendor coupling | ✗ (enterprise SSO later via OIDC) |
| Clerk | Polished | External SaaS holding residents' identities; cost per MAU | ✗ |
| Hand-rolled | Full control | Security risk | ✗ |

Privileged roles (owner, admin, platform) must enrol TOTP before reaching the app; residents
and other staff can opt in. Sessions are 7 days sliding, 12 h for privileged roles. Rate-limit
counters are stored in the **database** (the in-memory default is per instance on serverless
compute, doc 07 §7.10); the cookie cache is off so revocation is immediate. Email OTP serves
verification and reset only, never as a second factor.

**Password policy (NIST SP 800-63B-4, accepted in grilling Q2).** Length is the control:
15+ characters for single-factor accounts, 8+ once TOTP is enrolled; ≥ 64 allowed; spaces and
all printable characters accepted; no composition rules, no forced expiry; common/breached
passwords rejected. Friction for less technical users is offset by a passphrase hint, a live
length meter, show/hide and paste (password managers). One `passwordSchema(hasMfa)` is shared
by the forms and the server hook. Full rationale: ADR-004.

---

## 5.9 Bulk import with dry run (F5)

| Option | Verdict |
|---|---|
| Parse and insert directly | ✗ partial imports, duplicates on retry, no review |
| **Staging (`import_rows`) → dry run (validate everything, write no domain rows) → human review → commit in chunks** | ✅ meets "dry run writes nothing", "retry idempotent", "invalid rows isolated" |

- Idempotency: `UNIQUE(org_id, kind, file_sha256)` per batch; each committed row stores
  `target_id`, so a resumed commit skips rows already done.
- Duplicates: matched within the organisation by normalised phone/email; the reviewer chooses
  skip or create (P2).
- Opening balances: one ledger entry per resident with `entry_type = 'opening_balance'` and a
  required provenance memo; the commit report shows Σ imported = Σ source (F5 AC).
- Safety: CSV formula-injection characters are neutralised on export; on import, cells are
  treated as data only.

---

## 5.10 One definition per metric (F16.2)

**Problem.** "Dashboard counts match detail lists and exports" (F16 AC) fails whenever each
screen writes its own query.

**Choice.** A `reports/metrics.ts` module defines each metric once as a query builder
(`sellableVacantBeds(ctx, filters)`, `overdueInvoices(ctx, filters)` …). The dashboard calls
`.count()`, the list calls `.page()` and the export calls `.stream()`, all on the same builder.
A test asserts count = list total = export rows for each metric.

---

## 5.11 Reminders and notification dedup (F13)

- Reminder schedule per open invoice: **3 days before due, on the due date, 3 days after**
  (configurable). Each has a dedup key `reminder:<invoiceId>:<kind>` enforced by
  `UNIQUE(org_id, user_id, dedup_key)` on notifications and on jobs, so a scheduler retry or
  overlapping run sends exactly one (F13 AC).
- No reminder is sent once the invoice is paid (checked at send time, not at schedule time).
- Previews (email subject, notification title) never contain amounts or personal data beyond
  the first name (F13.3); details are shown after sign-in.
- Preferences: residents can opt out of non-essential channels; dues reminders stay in-app
  (essential) even if email is off. Delivery status and failures are listed for staff.

---

## 5.12 UI architecture and design consistency (N13, ADR-013)

| Option | Verdict |
|---|---|
| **Server components for data pages; client components only for interaction (forms, tables, dialogs)** | ✅ less JS, data never fetched from the browser with tenant ids |
| Client-side SPA with an API | ✗ duplicates the API layer; more surface |

- Forms: React Hook Form + the module's Zod schema on the client for instant feedback; the
  server action re-validates and is the authority. Pending state disables submit (no double
  submit); field errors map back to inputs; input is kept after a failure.
- Every page has explicit **loading, empty, error and success** states; tables have empty
  states with the next action ("Add your first property").
- Status shown by **label + colour + icon**, never colour alone (PRD §11). Bed board legend:
  Vacant, Reserved, Occupied, Cleaning, Maintenance, Blocked.
- Layout: management sidebar (Overview, Properties, Rooms & Beds, Residents, Finance,
  Maintenance, Staff, Reports, Settings: PRD §11) and a mobile-first resident portal (Home, My
  Room, Payments, Complaints, Notices, Documents, Profile). Phase 2 modules are hidden, not
  greyed out.
- Type and tokens (app-redesign, 2026-12-07): one type system for the whole product, Instrument
  Sans for text and Bricolage Grotesque (600, negative tracking) for headings and big numbers,
  both loaded once in the root layout through `next/font`; no italics, no all-caps labels. The
  palette is the landing's, as tokens in `globals.css` (light and dark, every text pair checked
  by `tests/ui/design-tokens.test.ts`); radius hierarchy: pills for buttons and badges, 12 px
  inputs, 20 px panels (`rounded-panel`), 28 px banners (`rounded-banner`); hairline borders,
  one soft shadow (`shadow-float`) only on popovers, dialogs and toasts. The bed-grid motif
  (`components/brand`) appears only in the auth photo panel and the Overview banner.
- Accessibility: Radix primitives (focus management, ARIA), visible focus rings, ≥ 44 px touch
  targets, axe checks in E2E, tested at 320 px.
- Formatting: `Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'})`; dates in
  the property timezone, with the time zone shown wherever an instant matters.
