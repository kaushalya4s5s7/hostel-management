# 4. High-Level Design

Requirement ids → doc 01; numbers → doc 02; contract → doc 03; ADRs → doc 08.

## 4.1 Topology (one application, Stage 0)

```
Browser (staff app / resident portal)
   │ HTTPS
   ▼
Amplify Hosting edge (CloudFront, ACM TLS, AWS WAF rate rules)        ← ADR-012, ADR-015
   │
   ├─ static assets (CDN)
   └─ Next.js SSR compute (Node.js 24, ap-south-1)                    ← ADR-001
        proxy.ts ─ request id, coarse redirect when no session cookie (≤ 10 s budget)
        pages / server actions / route handlers ─► services ─► data layer
            │                │               │            │
            ▼                ▼               ▼            ▼
     PostgreSQL 16     Amazon S3        Amazon SES    Payment provider
     (RDS, TLS)        (private docs)   (email)       (simulated | Razorpay test)
            ▲
EventBridge Scheduler ─ every 5 min ─► Lambda (55 s) ─► POST /api/jobs/run (shared secret)  ← ADR-010
```

- All state lives in Postgres or S3; compute instances are stateless (SYSTEM-DESIGN A5).
- Optional/Stage 1 components (SQS workers, RDS Proxy, private RDS + NAT) are in doc 06 §6.4.

## 4.2 Data model

Conventions:
- `id uuid` primary keys (`gen_random_uuid()`).
- Every tenant table has **`org_id`** (FK, NOT NULL); property-owned tables also have
  `property_id`.
- Money is `bigint` **paise**, with `CHECK` signs (ADR-006).
- Timestamps are `timestamptz` (UTC); calendar dates (stays, billing periods, due dates) are
  `date` in the property timezone.
- Lifecycle columns are Postgres enums or `text` + `CHECK`.
- Referenced business records are **archived, never deleted** (F1.3).

### 4.2.1 Identity, tenancy, access (F1, F14, F17)
| Table | Key columns | Constraints that encode invariants |
|---|---|---|
| `user`, `session`, `account`, `verification`, `two_factor` | Owned by Better Auth (ADR-004) | Session rows deleted on revoke |
| `organizations` | name, `slug`, `is_demo`, `status` (active/grace/read_only/closed) | `UNIQUE(slug)` |
| `memberships` | org_id, user_id, `role`, `all_properties` bool, `status` (active/revoked), revoked_at | `UNIQUE(org_id, user_id, role)`; resident role links to `residents.user_id` |
| `membership_properties` | org_id, membership_id, property_id | PK(membership_id, property_id): explicit property scope; deny when empty and `all_properties = false` |
| `platform_roles` | user_id, role (platform_admin/support_operator) | `UNIQUE(user_id, role)` |
| `invitations` | org_id, email, role, property_ids, `token_hash`, expires_at, accepted_at, resident_id? | `UNIQUE(token_hash)`; single use (accepted_at set once) |
| `support_access_grants` | org_id, operator_user_id, granted_by, reason, expires_at, revoked_at | `CHECK (expires_at > created_at)`; reason NOT NULL |

### 4.2.2 Properties and inventory (F1, F2)
| Table | Key columns | Constraints |
|---|---|---|
| `properties` | org_id, `code`, name, address, `timezone`, `mode` (pg/hostel/coliving), `status` (active/archived); policies: `notice_days`, `billing_day`, `grace_days`, `late_fee_paise`, `hold_hours`, `checkout_retention_days` | `UNIQUE(org_id, code)`; policy `CHECK`s (≥ 0, billing_day 1–28) |
| `blocks`, `floors` | property_id, name / label, level | `UNIQUE(property_id, name)` |
| `room_types` | property_id, name, capacity, amenities[] | `UNIQUE(property_id, name)` |
| `rate_cards` | room_type_id, `monthly_paise`, `deposit_paise`, `effective_from` | `UNIQUE(room_type_id, effective_from)`; amounts ≥ 0 (P33) |
| `rooms` | property_id, block_id, floor_id, room_type_id, `number`, accessible, status | `UNIQUE(property_id, number)` |
| `beds` | property_id, room_id, `code`, `condition` (ready/cleaning/maintenance/blocked), archived_at | `UNIQUE(property_id, code)` (F2.3) |

**Bed state shown to users** is derived from two sources, each the single truth for its part:
`blocked`/`maintenance`/`cleaning` come from `beds.condition`; `occupied`/`reserved` come
from active `stays`; otherwise `vacant`. **Sellable** = `condition = 'ready'` and not archived;
**physical capacity** = all non-archived beds (F2.4, F16.2).

### 4.2.3 Residents and documents (F4)
| Table | Key columns | Constraints |
|---|---|---|
| `residents` | org_id, user_id?, full_name, `name_normalized`, `email` (lower), `phone_e164`, emergency contact (name, phone, relation), `id_doc_type`, `id_doc_last4`, `verification_status`, `onboarding_status`, `status` (prospect/active/notice/checked_out) | Indexes for duplicate review within the org (P2, P22). **No full ID numbers stored** (N6) |
| `documents` | org_id, `owner_type`, owner_id, `kind` (id_proof/agreement/photo/receipt/payment_proof/evidence), `storage_key`, file_name, content_type, size_bytes, `status` (pending_upload/uploaded/verified/rejected) | `UNIQUE(storage_key)`; `CHECK(size_bytes ≤ 5 MB)`; type allow-list `CHECK` |

### 4.2.4 Allocation and stays (F3, F6)
| Table | Key columns | Constraints |
|---|---|---|
| `stays` | org_id, property_id, resident_id, bed_id, `kind` (hold/stay), `status` (active/ended/cancelled/expired), `period daterange` `[start, end)`, `hold_expires_at`, `monthly_rate_paise`, `deposit_paise`, `billing_cycle` (monthly/quarterly/semester/annual), `checked_in_at`, rules_ack_at, keys_issued, `previous_stay_id`, transfer_reason, cancel_reason | **`EXCLUDE USING gist (bed_id WITH =, period WITH &&) WHERE (status = 'active')`**: no double allocation (F3.4, ADR-007). **`EXCLUDE USING gist (resident_id WITH =, period WITH &&) WHERE (status = 'active' AND kind = 'stay')`**: one bed per resident at a time. `CHECK (kind <> 'hold' OR hold_expires_at IS NOT NULL)` |

States: a hold is `kind = hold`. An expected arrival is `kind = stay`, `checked_in_at IS NULL`
(reserved, not occupied, F6.2). Occupancy is `kind = stay`, `checked_in_at IS NOT NULL`. The
stay ends at physical exit (F10.3). A transfer ends one stay and starts another linked by
`previous_stay_id` (F3.3). The agreed rate is a snapshot on the stay (P34).

### 4.2.5 Billing (F7)
| Table | Key columns | Constraints |
|---|---|---|
| `billing_settings` | property_id (PK), cycle_start_month (1–12, default 1), updated_by | The month quarterly, semester and annual periods count from (A87); kept apart so `properties` is untouched |
| `charge_templates` | property_id, name, `kind` (fee/extra/discount/concession), monthly_paise > 0, archived_at | discount/concession stored positive, applied negative; `UNIQUE(property_id, lower(name)) WHERE archived_at IS NULL` |
| `stay_charges` | stay_id, template_id?, kind, description, monthly_paise > 0, effective_from, effective_to (exclusive), ended_by, idempotency_key | Resident-specific recurring extras/discounts (P33); billed like rent, follows a transfer; never deleted |
| `cycle_runs` | property_id, `period_start`, status (queued/running/completed/failed), pass, cursor_resident_id, residents_examined, invoices_issued, credits_issued, total_paise, job_id | `UNIQUE(property_id, period_start)`; a re-run is a new `pass` of the row |
| `invoice_corrections` | invoice_id, kind (adjustment/void), line_kind, amount_paise, reason, status (pending_approval/applied/rejected), requested_by, decided_by, result_invoice_id, idempotency_key | `UNIQUE(org_id, idempotency_key)`; every adjustment or void leaves one row (maker-checker, A85) |
| `invoice_sequences` | org_id, next_number | One row per org; `UPDATE … RETURNING` gives gap-free numbers |
| `invoices` | org_id, property_id, resident_id, stay_id, `number`, `kind` (cycle/adhoc/deposit/**adjustment**/settlement), period_start, issue_date, due_date, `status` (issued/partially_paid/paid/void: no drafts), `total_paise`, `snapshot jsonb`, late_fee_paise, late_fee_from, `adjusts_invoice_id`, `adjustment_reason` (manual/stay_credit/late_fee), voided_at/by/reason, pdf_stored_at, void_pdf_stored_at | `UNIQUE(org_id, number)` (gap-free across kinds); **`UNIQUE(org_id, property_id, resident_id, period_start) WHERE kind = 'cycle' AND status <> 'void'`** (F7.3, ADR-008; the property was added, A81); `UNIQUE(stay_id) WHERE kind = 'deposit' AND status <> 'void'`; `UNIQUE(adjusts_invoice_id) WHERE adjustment_reason = 'late_fee' AND status <> 'void'`; total ≥ 0 except an adjustment; **a trigger allows only the void fields, the paid statuses and the set-once PDF markers to change, and no delete**; a deferred trigger checks Σ lines = total |
| `invoice_lines` | invoice_id, `kind` (rent/deposit/fee/extra/discount/concession/late_fee/proration/adjustment), description, amount_paise (signed), stay_id, stay_charge_id, period_from, period_to, capped, position | Append-only (no UPDATE/DELETE, trigger and revoked privileges); corrections are adjustment invoices (F7.4); the late fee is its own adjustment invoice, not a flag on the invoice |

### 4.2.6 Payments, ledger, reconciliation (F8, F9)
| Table | Key columns | Constraints |
|---|---|---|
| `payments` | org_id, property_id, resident_id, `method` (cash/bank_transfer/upi_offline/online/opening_balance; the last only from the bulk import, no notice), `provider`, provider_order_id, provider_payment_id, checkout_url, `status` (pending/succeeded/failed/reversed), `amount_paise`, received_on, requested_invoice_ids, expires_at, failure_code, reference, note, proof_document_id, proof_status (pending/accepted/rejected), review fields, `receipt_number`, `snapshot` (everything the receipt shows), ledger_transaction_id, reversal fields (at, by, reason), PDF markers, recorded_by, `idempotency_key` | `CHECK(amount_paise BETWEEN 1 AND 10^12)`; reference required for bank/UPI; receipt number iff succeeded or reversed; `UNIQUE(provider, provider_payment_id)`; `UNIQUE(org_id, idempotency_key)`; `UNIQUE(org_id, receipt_number)`; one pending online payment per resident (partial unique index); a trigger lets only the status (the state machine), `failure_code` and set-once fields change; never deleted |
| `payment_allocations` | payment_id **or** settlement_id (exactly one: money from a payment, or from the deposit at a settlement, ADR-033), invoice_id, amount_paise, released_at/by/reason | `CHECK(amount_paise > 0)`; Σ live per payment ≤ payment amount, Σ live per invoice ≤ adjusted total (checked under row locks + invariant test); a trigger lets only the release fields change, once; never deleted |
| `receipt_sequences` | org_id, next_number | The gap-free `RCT-` counter, locked last in a payment write |
| `payment_events` | org_id (NOT NULL), provider, `event_id`, kind, payment_id, provider_payment_id, amount_paise, body_sha256, outcome (applied/no_change/duplicate/error), error_code | **`UNIQUE(org_id, provider, event_id)`** (duplicate callbacks, F8 AC); a tenant table with forced RLS (ADR-025); no raw payload; append-only |
| `provider_settlements` | org_id, provider, settlement_ref, provider_payment_id, gross_paise, fee_paise, tax_paise, net_paise, settled_on, notes_org, matched_payment_id?, matched_by/at, fee_transaction_id | `UNIQUE(org_id, provider, settlement_ref, provider_payment_id)`; one settlement per matched payment; the match fields are set once |
| `ledger_transactions` | org_id, resident_id?, `type` (charge/payment/allocation_credit/adjustment/deposit/settlement/refund/opening_balance/reversal/provider_fee), source_type, source_id, `reverses_transaction_id`, memo, created_by, created_at | **Append-only** (trigger); `UNIQUE(reverses_transaction_id)` (reverse once) |
| `ledger_entries` | transaction_id, org_id, resident_id?, `account`, `amount_paise` (signed: debit +, credit −) | **Append-only** (trigger); **Σ amount per transaction = 0** (deferred constraint trigger) (ADR-006) |

Double-entry postings (debit +, credit −):

| Event | Entries |
|---|---|
| Rent/fee charge (invoice issued) | receivable +X; revenue_rent/revenue_fees −X |
| Deposit charge | receivable +D; deposit_liability −D |
| Payment received | cash_clearing +P; receivable −P |
| Provider fee (on settlement) | provider_fees +F; cash_clearing −F |
| Deduction at checkout (posted at approval, with the dues offset: one `settlement` transaction) | deposit_liability +Q; revenue_deductions −Q |
| Dues offset from deposit | deposit_liability +O; receivable −O |
| Refund paid (its own `refund` transaction, after approval) | deposit_liability +(H − Q − O); receivable +C; cash_clearing −R |
| Opening balance (import) | receivable +B; revenue_rent −B (memo = provenance) |

Derived: dues = Σ receivable; deposit held = −Σ deposit_liability. **Invariant:** a
resident's deposit_liability balance is never > 0 (so refund ≤ refundable). Revenue reports
read revenue accounts only, so deposits never count as revenue (F11.3).

### 4.2.7 Notice, checkout, settlement (F10)
| Table | Key columns | Constraints |
|---|---|---|
| `notices` | stay_id, resident_id, `submitted_at`, submitted_by, intended_exit_date, `computed_exit_date`, status (active/withdrawn/completed), `original jsonb` | Original preserved (F10.3); one active notice per stay (partial unique) |
| `settlements` | org_id, property_id, stay_id, resident_id, status (draft/pending_approval/disputed/returned/approved/closed/refunded/cancelled), inspection (items jsonb, notes, inspected_by, at), submitted_by/role/at/count, dispute reason/at/response, return_reason, **figures null until approval:** `deposit_held_paise`, `deductions_paise`, `dues_offset_paise`, `credit_due_paise`, `refundable_paise`, `remaining_dues_paise`, approved_by/at, ledger_transaction_id | `UNIQUE(stay_id) WHERE status <> 'cancelled'`; a trigger allows forward status changes only and makes the figures and approval set-once; no delete; the approver ≠ submitter at or above the threshold is enforced in the service (A6) |
| `settlement_deductions` | org_id, settlement_id, category (damage/missing_item/cleaning/notice_shortfall/unpaid_charges_other), description, amount_paise, evidence_document_id, position | `CHECK(amount_paise > 0)`; a trigger allows insert/delete only while the settlement is draft, returned or disputed, and never UPDATE |
| `refunds` | org_id, settlement_id, amount_paise, method (cash/bank_transfer/upi), reference, paid_on, recorded_by/role/at, ledger_transaction_id, idempotency_key | **`UNIQUE(settlement_id)`** (no duplicate refund); `UNIQUE(org_id, idempotency_key)`; `CHECK(amount_paise > 0)`; amount = refundable under lock (A123); never updated or deleted (trigger and grants) |

### 4.2.8 Operations (F11, F12, F13, F14)
| Table | Key columns | Constraints |
|---|---|---|
| `expense_categories` (**not built**, A134: a fixed list in code), `expenses` | property_id, category (check), vendor, description, amount_paise, spent_on, mode, receipt_document_id (composite FK to `documents`, set once), recorded_by, voided_at/by/reason, idempotency_key | amount 1 to 10^12; `UNIQUE(org_id, idempotency_key)`; a trigger refuses DELETE and any UPDATE but the void fields (once), the receipt (once) and, only while `app.purging = 'on'` (set by the purge's transaction), the placeholders `Removed` / NULL for vendor and description; RLS forced |
| `report_exports` | requested_by, report, format, filters (jsonb, with the property scope the file covers), as_of, status (queued/running/ready/failed), failure_reason, row_count, size_bytes, storage_key, job_id, idempotency_key, ready_at | `UNIQUE(org_id, idempotency_key)`; no DELETE for `app_rw`; RLS forced; not in the organisation export (`EXPORT_EXCLUDED`); `documents.owner_type` gains `expense` |
| `tickets` | property_id, room_id?, bed_id?, resident_id?, category, title, description, `priority` (low/normal/high/emergency), `status` (open/assigned/in_progress/resolved/closed/reopened), assignee_membership_id, team, resolved_at, closed_at, `location_note` (≤ 200 characters), `raised_by_user_id`, `raised_by_role`, `idempotency_key` | Transitions in one table (P32); `UNIQUE(org_id, idempotency_key)`; `UNIQUE(id, property_id)` (a task's ticket); room belongs to the property by composite FK; never deleted (maintenance) |
| `ticket_events` | ticket_id, type, from_status, to_status, note, actor_user_id, actor_role | Append-only (trigger, and no UPDATE/DELETE/TRUNCATE grant for `app_rw`) (F12.2); types include `emergency_routed` and `priority_changed` |
| `tasks` | property_id, title, details?, assignee_membership_id, `due_on` (date, the property's calendar), status (open/done/cancelled), ticket_id?, created_by_user_id, completed_at, `idempotency_key` | Assignee must hold a membership with the property in scope (checked by the service); `UNIQUE(org_id, idempotency_key)`; the ticket is in the task's property (composite FK to `tickets(id, property_id)`); never deleted (maintenance, ticket 04: `due_at` became the date `due_on`) |
| `announcements` | title (1–120), body (1–5,000), `urgent`, `audience_roles[]`, published_by_user_id/role, `staff_count`, `resident_count`, `recipient_count` (written once), `idempotency_key`, created_at (communications: `publish_at` arrives with part 2) | `UNIQUE(org_id, idempotency_key)`; `UNIQUE(id, org_id)`; roles non-empty and a subset of the org roles; **immutable**: no UPDATE, DELETE or TRUNCATE for `app_rw` |
| `announcement_properties` | announcement_id, property_id (replaces `property_ids[]`: composite FKs keep a row inside one organisation) | PK `(announcement_id, property_id)`; immutable like `announcements` |
| `notifications` | user_id, kind (announcement/announcement_urgent/ticket_update/dues_reminder), title, `body` (null for announcements: the text lives on the announcement), link (an in-app path), `announcement_id?`, read_at, `dedup_key` | **`UNIQUE(org_id, user_id, dedup_key)`** (one per intended event, F13 AC); index `(org_id, user_id, read_at, created_at DESC)`; `app_rw` may update only `read_at`, never delete |
| `notification_preferences` | user_id, org_id, kind, channel (in_app/email), enabled | PK `(user_id, org_id, kind, channel)`; upserted, never deleted; only optional pairs are stored |
| `email_deliveries` | `source_type` (announcement/invoice), `source_id`, user_id, `to_masked`, kind, status (queued/sending/sent/failed/skipped/bounced; error codes `MAIL_REJECTED`, `MAIL_UNAVAILABLE`, `NO_ADDRESS`, `OPTED_OUT`, `REVOKED`, `NOT_DUE`, `ORG_CLOSED`, `MAIL_BOUNCED`, `MAIL_COMPLAINT`; a partial index on failed rows serves the retries), `attempts`, `locked_until` (lease), last_attempt_at, sent_at, provider_message_id, `error_code` (a code, never the provider's message), `dedup_key` | **`UNIQUE(org_id, dedup_key)`**; partial index `(status, locked_until)` for queued/sending (part 2's runner); delivery failures visible (F13.2); never deleted; `bounced` reserved (TD92) |
| `scheduled_announcements` | property_ids[], audience_roles[], title, body, urgent, `publish_at`, status (scheduled/published/cancelled/failed), `failure_code`, `announcement_id` (composite FK), created_by user/role, cancelled_by/at, `idempotency_key` | `UNIQUE(org_id, idempotency_key)`; index `(org_id, status, publish_at)`; RLS forced; `app_rw` updates only the status columns (title and body never change, except that purge, flagged by `app.purging`, replaces them with `Removed`), never deletes |

### 4.2.9 Jobs, imports, subscriptions, audit
| Table | Key columns | Constraints |
|---|---|---|
| `jobs` | org_id (**a tenant table**, ADR-023), `type`, payload (ids only), `dedup_key`, status (queued/running/succeeded/failed/dead), attempts, max_attempts, run_after, locked_until, last_error | `UNIQUE(org_id, dedup_key) WHERE dedup_key IS NOT NULL`; RLS forced; claimed with `FOR UPDATE SKIP LOCKED` inside the organisation's `withTenant` (ADR-010, ADR-023) |
| `import_batches` | property_id, kind (inventory/residents/opening_balances/occupancy), status (pending_upload, uploaded, parsing, parsed, mapped, validating, validated, committing, committed, failed, cancelled), file_name, `storage_key` (internal, deleted at commit or cancel), `file_sha256`, headers, mapping, cutover_date, source, note, row_count, counts, cursor_row, control_count and control_total_paise (opening balances), last_error, commit_started_at, created_by | **`UNIQUE(org_id, kind, file_sha256) WHERE status <> 'cancelled'`** (idempotent batch, F5.3); composite FK to `properties`; RLS forced, no DELETE for `app_rw` |
| `import_rows` | batch_id, row_number, `data` (cells by header; an ID number only as its last 4 characters), `norm` (normalised values of the dry run), outcome (pending/valid/invalid/duplicate/exists), errors, resolution (skip/create), target_id, committed_at | `UNIQUE(batch_id, row_number)`; RLS forced, no DELETE |
| `plans` | `code`, name, max_beds, max_properties, features | `UNIQUE(code)`; seeded (PRD §12 tiers) |
| `subscriptions` | org_id, plan_id, status (trialing/active/read_only/closed; grace is computed), trial_ends_at, current_period_end, closed_at, closed_by, purge_after, status_before_closure, purged_at | `UNIQUE(org_id)`; `closed` if and only if the closure columns are set; `purged_at` only when closed |
| `support_cases`, `support_messages` | org_id, opened_by, subject, status / body, author | — |
| `org_exports` | requested_by, status (running/ready/failed/purged), failure_reason, storage_key, size_bytes, sha256, row_counts, started_at, ready_at | `UNIQUE(org_id) WHERE status = 'running'`; no DELETE for `app_rw`; export stays available in read-only and closed (F17.3); the zip is in private storage, never in a document row |
| `audit_log` | `bigserial` id, org_id, actor_user_id, actor_role, action, entity_type, entity_id, property_id, reason, before, after, request_id, created_at | **Append-only (trigger)**; written in the same transaction as the change (P35) |

### 4.2.10 Invariants (checked by constraints, services and `assertInvariants()` in tests)
1. No two active stays overlap on one bed; a resident has at most one active stay at a time.
2. A bed that is blocked, maintenance, cleaning or archived is never allocated.
3. At most one non-void cycle invoice per resident per period; issued invoices never change.
4. Σ allocations of a payment ≤ its amount; Σ allocations of an invoice ≤ its total; invoice
   `status` matches its allocations.
5. Ledger rows are never updated or deleted; every ledger transaction sums to zero; resident
   dues = Σ receivable = Σ issued invoice totals − Σ payments ± adjustments; deposit_liability
   balance ≤ 0.
6. Refund ≤ refundable balance, at most one per settlement; refundable = deposit held −
   deductions − dues offset ≥ 0.
7. Every row read or written belongs to the caller's organisation and permitted properties.
8. Every mutation writes exactly one audit row in the same transaction.
9. Every external side effect (email, notification) is recorded in the transaction and
   dispatched after commit.

## 4.3 Indexes (rule: `org_id` → equality → sort → range)

| Index | Serves |
|---|---|
| `beds(org_id, property_id, condition)` | Occupancy board, sellable counts |
| `stays(org_id, bed_id)` + the gist exclusion index | Bed status, allocation checks |
| `stays(org_id, property_id, status, kind)` | Arrivals (checked_in_at null), departures |
| `stays(org_id, resident_id, period)` | Resident timeline |
| `residents(org_id, status, name_normalized)` | Resident list + search |
| `residents(org_id, phone_e164)`, `residents(org_id, email)` | Duplicate review (F4.4), import dedup (F5.2) |
| `invoices(org_id, resident_id, issue_date DESC, id DESC)`, `invoices(org_id, property_id, issue_date DESC, id DESC)` | Resident invoices, the Billing list (issue date, not period: adjustments and deposits have none) |
| `invoices(org_id, property_id, due_date) WHERE status IN ('issued','partially_paid')` | Overdue dues, reminders (doc 02 §2.3) |
| `payments(org_id, resident_id, received_at DESC, id)` | Receipts, ledger |
| `payments(org_id, status, received_at) WHERE method = 'online'` | Reconciliation (unmatched) |
| `ledger_entries(org_id, resident_id, account, transaction_id)` | Ledger view, balances per account |
| `tickets(org_id, property_id, status, priority, created_at DESC)` | Ticket queue |
| `tickets(org_id, assignee_membership_id, status)` | Maintenance staff work list (F14 AC) |
| `notifications(org_id, user_id, read_at, created_at DESC)` | Inbox |
| `jobs(status, run_after) WHERE status = 'queued'` | Job claiming (not tenant-scoped by design) |
| `audit_log(org_id, entity_type, entity_id, created_at)`, `audit_log(org_id, created_at)` | History, activity view (F14.1) |
| `expenses(org_id, property_id, spent_on)` | Finance reports |

List ordering always has a unique tiebreak (`…, id`) included in the index (P21).

## 4.4 Request pipeline

0. **Edge** (CloudFront + WAF): TLS, buffering, per-IP rate rules.
1. **`proxy.ts`**: sets or validates `X-Request-ID` (`^[A-Za-z0-9-]{1,64}$`, else generates
   one); redirects to sign-in when an app route has no session cookie. It makes no DB calls.
   This is a convenience only, not security.
2. **Entry point** (page, server action or route handler):
   `getCtx()` → session (Better Auth, DB lookup) → user → active organisation (from the URL
   slug) → active membership and role → permitted property ids. No session → 401/redirect;
   no membership in that org → **404**.
3. **Validate**: a Zod schema parses the input; failure → `fieldErrors` / 400.
4. **Authorise**: `authorize(ctx, permission, resource)`; failure on a foreign or unseen
   resource → 404, on a visible resource without the permission → 403.
5. **Entitlements** (writes only): subscription status and plan quotas (F17); read-only → 403
   with a reason code.
6. **Service**: one transaction (`withTenant`) that first sets `app.org_id` for RLS, then holds
   the scoped queries + constraint checks + audit row + outbox rows.
7. **Result**: a typed `Result` for server actions, or the `{error}` envelope for routes (doc 03
   §3.4); one structured log line with a reason code on rejection.

## 4.5 Write flows (transaction boundaries)

### Allocate a bed (hold → assign) (F3.1, F3.2)
```
validate input (resident, bed, start date, rate)       authorize(allocation.manage, property)
BEGIN
  SELECT bed … FOR UPDATE                    -- condition must be 'ready' and not archived, else 409 BED_NOT_SELLABLE
  UPDATE stays SET status='expired' WHERE bed_id=? AND kind='hold' AND status='active' AND hold_expires_at <= now()
  INSERT stays(kind, status='active', period=[start, NULL), rate snapshot, …)
     └─ exclusion violation → ROLLBACK → 409 BED_UNAVAILABLE ("bed was just taken")   (one winner)
  INSERT audit_log; INSERT notifications/outbox (resident invite if new)
COMMIT
```

### Transfer (F3.3)
```
BEGIN
  SELECT old stay … FOR UPDATE (must be active, checked in)
  UPDATE old stay SET period = [start, effective_date), status='ended'
  INSERT new stay [effective_date, NULL) on the new bed, previous_stay_id=old, new rate snapshot
     └─ exclusion violation → ROLLBACK (old stay untouched) → 409
  UPDATE old bed SET condition='cleaning'
  audit
COMMIT
```
Billing reads stay periods, so invoices before the effective date are unaffected and the next
cycle prorates both stays (F3 AC).

### Check-in (F6)
```
BEGIN
  SELECT stay … FOR UPDATE   (kind='stay', active, checked_in_at IS NULL, else 409 ALREADY_CHECKED_IN)
  backdating (date < today in property tz) requires permission stay.backdate, else 403
  UPDATE stay SET checked_in_at, rules_ack_at, keys_issued, period start = arrival date
  INSERT deposit invoice (kind='deposit') if deposit > 0 and none exists → ledger +deposit_liability on payment
  audit; enqueue resident portal invite
COMMIT
```
Billing starts at the check-in date (F6.1), so check-in can only happen once (F6 AC).

### Billing cycle run (F7) as a chunked job (as built, billing)
```
startCycleRun: INSERT cycle_runs(property, period_start) ON CONFLICT DO NOTHING; lock the row;
  queued/running → return it (existing); completed/failed → pass + 1; enqueue
  job('billing.cycle_run', dedup 'cycle:<run>:<pass>') in the same transaction; audit cycle_run.started
runner: claim the job (SKIP LOCKED, lease) → ONE chunk per call, each its own transaction:
  BEGIN
    lock the run, then the chunk's residents (FOR UPDATE, id order)         -- lock order: run, resident,
    load stays, coverage, charges, existing invoices in a few grouped queries --   invoices, sequence
    per resident: stay credits for stays that ended inside a billed period (stay_credit adjustment),
                  then each stay billed from its coverage to the end of its own period that contains
                  the run's period start (rent / proration lines + charges, discounts capped),
                  skipped when the (property, resident, period) cycle invoice already exists
                  → INSERT invoice (number from invoice_sequences, snapshot) + lines + ledger
                    transaction (receivable +total, revenue −) + audit invoice.issued
                  → a deposit invoice for a chain's first stay billed for the first time
                  → a late-fee job for the cycle invoice (when the property has a late fee)
    UPDATE cycle_runs progress and cursor
  COMMIT  → `done: false` re-queues the job at once until the last chunk
```
The late fee is a job per cycle invoice (not a daily sweep): due at the start of `due_date +
grace_days + 1` in the property's time zone, it issues one `late_fee` adjustment invoice if the
invoice is not void and its amount due is above 0; the database holds "once" with a unique
index (A86). A void reverses the invoice's ledger transaction once and frees the cycle key.

### Record an offline payment (F8.1, F8.2) (as built)
```
BEGIN
  lock the resident row; look the idempotency key up ── found → return the existing payment (retry-safe)
  lock the resident's payable invoices (id order); plan the allocation: picked invoices first, then oldest due
  next receipt number (receipt_sequences, locked last); post the ledger transaction first:
    cash_clearing +amount / receivable −amount (source = the payment's id)
  INSERT payments(status='succeeded', receipt_number, snapshot, ledger_transaction_id)  + payment_allocations
  UPDATE invoice status from its allocations (issued / partially_paid / paid)
  audit payment.recorded; in-app notice to the resident
COMMIT
```
Advance credit is the part of a succeeded payment not allocated; it is applied again whenever an
invoice is issued for the resident in the property and whenever an allocation is released.

### Online payment (F8.3) (as built)
```
resident: startOnlinePayment
  TX1  supersede the resident's live pending payment; INSERT payments(status='pending', expires_at,
       requested_invoice_ids); enqueue payments.expire_online (expires_at + 5 min); audit payment.started
  provider.createCheckout(…)   ── outside any transaction; failure → payment failed (PROVIDER_UNAVAILABLE)
  TX2  store provider_order_id and checkout_url
provider → POST /api/webhooks/payments/:provider
  size ≤ 64 KB; verify the HMAC on the raw bytes (constant time) ── invalid → 401, logged, nothing stored
  parse; organisation and payment come only from the verified event's notes
    unknown or purged organisation, or a payment that isn't the organisation's → 200 ignored (not stored)
  BEGIN (withTenant)  duplicate (org, provider, event id) → 200 duplicate
    lock the resident, then the payment; apply the state machine; INSERT payment_events with the outcome
    on success: allocation (requested invoices first) + receipt + ledger + audit payment.succeeded (system)
  COMMIT → 200 quickly, no provider call
```
A browser redirect back from the provider only *displays* status; it never marks a payment
succeeded (F8.3). A settlement matched by an accountant is also a provider confirmation.

### Checkout and settlement (F10)
```
notice: INSERT notices(submitted_at=now, computed_exit_date = submitted_at + notice_days (property policy), original snapshot)
prepare: settlement(draft) → inspection + deductions; figures are live from the ledger:
         H = −Σ deposit_liability, D = Σ receivable, Q = Σ deductions, O = min(max(D,0), H − Q),
         C = max(−D,0), R = H − Q − O + C (≥ 0)
exit: confirm physical exit → stay.status='ended', period end = exit date → bed.condition='cleaning'
      (final billing: credits for days billed after the exit, invoice for the days never billed)
submit (only after the exit, D4) → pending_approval; approve: approver ≠ submitter when R ≥ threshold (A6)
BEGIN (approve; lock resident, then settlement)
  recompute H, D, Q, O, C, R; R ≠ what the approver saw → 409 SETTLEMENT_CHANGED
  store the figures (set once); ONE `settlement` ledger transaction (D8): deductions
  (deposit_liability +Q / revenue_deductions −Q) and the dues offset (deposit_liability +O /
  receivable −O); status approved, or closed when R = 0
COMMIT
BEGIN (refund, ticket 05; lock resident, then settlement)
  SELECT settlement … FOR UPDATE (must be approved)
  INSERT refunds(settlement_id UNIQUE, amount = R)  ── duplicate → 409 ALREADY_REFUNDED
  ONE `refund` ledger transaction: deposit_liability +(H − Q − O), receivable +C, cash_clearing −R;
  deposit_liability balance ≤ 0 checked before commit
COMMIT
```

### File upload (F4.2, F11.1, F12.1)
```
request upload: validate type/size → authorize → INSERT documents(status='pending_upload', key=org/<org>/<uuid>)
               → presigned POST (5 min; policy: content-length-range ≤ 5 MB, content-type, exact key)
browser POSTs to S3 → confirm: HEAD (size) + ranged GET of the first bytes (magic number in allow-list)
               → status='uploaded' → audit       (mismatch → status='rejected', object deleted)
download: authorize(document) → presigned GET (60 s; response overrides: attachment, nosniff)
```
An S3 object without a confirmed row is an orphan that the sweep job removes. A row is never
`uploaded` without its object (durability rule, doc 06 §6.1).

### Import commit (F5)
```
requestImportUpload → batch pending_upload + presigned POST; browser uploads; confirmImportUpload reads the
  object (≤ IMPORT_MAX_BYTES), checks it, hashes it ── same hash as a live batch of the kind → existing batch
import.parse job: first sheet → import_rows (ID numbers cut to their last 4) → proposed mapping → 'parsed'
setImportMapping → 'mapped'; import.validate job (IMPORT_CHUNK_ROWS per call): one lookup per rule per chunk
  → outcome and errors per row, counts and control totals → 'validated' (writes no domain row, no audit)
setRowResolutions (skip/create per duplicate) → commitImport(confirm totals for opening balances)
import.commit job (chunks): BEGIN per chunk; each row in its own savepoint through the domain function the
  form uses (createResident / createRoomIn / issueOpeningBalance), target_id stored, a row that fails now
  becomes invalid; a chunk that throws rolls back and is retried; COMMIT; the file is deleted at 'committed'
```

## 4.6 Module layout

See doc 09 §9.3 for the folder tree. Ownership:

| Path | Owns |
|---|---|
| `src/app/**` | Routes, layouts, server actions, route handlers: parse → call one service → shape the result |
| `src/server/db/schema/*` | Drizzle tables, enums, relations (one file per module) |
| `src/server/db/scoped.ts` | Scoped query helpers that require a `Ctx`; `withTenant()` (transaction + RLS `set_config`) |
| `src/server/auth/*` | Better Auth config; `getCtx()` |
| `src/server/authz/*` | Role → permission matrix; `authorize()` |
| `src/server/<module>/service.ts` | Business rules, transactions, audit, outbox |
| `src/server/<module>/schemas.ts` | Zod input schemas (shared with forms) |
| `src/server/adapters/*` | Storage, mail, payments, clock (interfaces + backends) |
| `src/server/jobs/*` | Runner, job handlers |
| `src/lib/*` | Pure helpers: money, dates, proration, formatting |
| `src/components/ui/*` | Design-system primitives |
| `src/components/<feature>/*` | Feature UI |
