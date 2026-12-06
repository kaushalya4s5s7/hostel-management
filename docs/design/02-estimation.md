# 2. Back-of-the-Envelope Estimation

Only numbers that **change a decision** are worked out. Each section ends with **Decision:**.
All inputs are assumptions unless a PRD section is cited. Requirement ids → doc 01.

## 2.1 Inputs

| Input | Value | Source |
|---|---|---|
| Organisation sizes to support | 20 / 200 / **20,000** beds | PRD §13 (performance test sizes) |
| Typical pilot organisation | 30–300 beds, 1–3 properties | PRD §1, §15 pilot mix |
| Platform size used for capacity planning | 1,000 organisations × 100 beds avg = 100,000 beds | Assumption (PRD §12 scenario has 1,010 customers) |
| Occupancy | 85 % of sellable beds | Assumption |
| Resident turnover (PG/hostel) | 50 % per year | Assumption |
| Billing | Monthly for most residents; 1 invoice per resident per cycle; ~3 lines per invoice | F7; assumption |
| Payments | ~1.3 per invoice (partials), 60 % online / 40 % offline | Assumption |
| Staff per organisation | 2–10 (pilot); up to 200 at 20,000 beds | Assumption |
| Platform limits | SSR invocation 60 s, request 6 MB, memory 2 GB (Amplify, ADR-015) | AWS docs (SYSTEM-DESIGN §B5) |
| Latency target | p95 < 2 s for common reads and the dashboard | N1 |

## 2.2 Row growth: is one PostgreSQL enough?

Largest organisation (20,000 beds, 17,000 residents active, +8,500 new residents a year):

| Table | Per year | How |
|---|---|---|
| invoices | 204,000 | 17,000 × 12 |
| invoice lines | 612,000 | × 3 |
| payments | 265,000 | × 1.3 |
| ledger entries | ~560,000 | invoice + payment + allocation + ~5 % adjustments/settlements |
| audit log | ~2,000,000 | ~10 audited mutations per resident per month |
| jobs/outbox | ~610,000 | ~3 emails/notifications per invoice |
| **Total** | **≈ 4.3 M rows/year** | ~2 GB with indexes |

Platform (100,000 beds) ≈ 21 M rows/year, ~10 GB. One PostgreSQL instance with good indexes
handles hundreds of millions of rows.

**Decision:** one PostgreSQL database, shared schema with `org_id` on every tenant row
(ADR-002, ADR-005). No sharding, no NoSQL. **Every index starts with `org_id`** (P21), so
sharding by organisation stays possible (Stage 3). The audit log is the largest table:
partition it by month when it passes **50 M rows** (doc 06 §6.4).

## 2.3 Dashboard and lists: compute live or cache counters?

- Occupancy board / counts: one indexed scan of a property's beds grouped by state. The
  largest single property is assumed ≤ 2,000 beds and the largest organisation has 20,000, so
  this is ≤ 20,000 index entries ≈ **5–20 ms**.
- Overdue dues: only *open* invoices matter. At any moment ≈ 1–2 cycles are open ≈
  17,000–34,000 rows, reached through a partial index on open invoices (`org_id, due_date`
  `WHERE status IN ('issued','partially_paid')`). Aggregating their outstanding amounts
  (allocation rows, ~1.3 per invoice) ≈ **20–60 ms**.
- Arrivals/departures/open tickets: small, indexed date-range counts.
- Total dashboard ≈ 6 queries ≈ **< 200 ms** at the 20,000-bed size, i.e. 10× under the 2 s budget.
- Caching would need per-tenant keys that every write invalidates, which gives a low hit rate.

**Decision:** live SQL aggregates with tenant-first and partial indexes; **no counter rows
and no cache** (P5 skipped, ADR-019). Invoice `status` is updated in the same transaction as
each allocation (state, not a counter), and an invariant test checks it. Benchmark at 20,000
beds before release (P23). If p95 > 2 s, add a per-org materialised summary, with that
benchmark as the trigger.

## 2.4 Billing cycle run: can it run inside one request?

- Per invoice: read the stay and rates, compute lines, insert invoice + lines + ledger entry +
  audit + outbox ≈ 6 writes ≈ **2–4 ms** in a batched transaction.
- 17,000 invoices × 3 ms ≈ **51 s**: too close to the **60 s** SSR timeout, before counting
  cold start or retries.
- A pilot organisation (≤ 300 beds) needs < 1 s.

**Decision:** cycle generation is a **job** (ADR-010), processed in **chunks of 500
residents per transaction** (≈ 1.5 s each), with each runner call working for at most
**`JOB_BATCH_SECONDS = 40`** (60 s limit − 20 s margin for cold start and response). The
largest organisation needs ~2 runner calls; the UI shows progress. Uniqueness
`(org_id, resident_id, cycle_period)` makes a retried or overlapping chunk harmless (ADR-008).

## 2.5 Database connections under serverless compute

- Peak load (largest organisation, billing week): 17,000 residents × 30 % paying in the first
  5 days ≈ 1,000 payments/day, plus staff traffic. That is on the order of **20–50 requests/s
  peak**, mostly reads.
- At ~150 ms server time per request, that needs ≈ 3–8 concurrent compute instances.
- With a pool of 3 connections per instance, that is ≈ **10–25 connections**. RDS
  `db.t4g.micro` allows ~80 connections; `db.t4g.small` ~170.

**Decision:** pool `max = 3`, idle timeout 10 s, connection timeout 5 s. Start at
`db.t4g.micro` (pilot) and scale the instance class by measured CPU/connections. **Trigger
for RDS Proxy:** connections > 70 % of `max_connections` (doc 06 §6.4).

## 2.6 File storage and the upload cap

- Per resident: 2 identity files + 1 agreement + ~2 complaint photos/year ≈ 5 files × ~1 MB ≈
  **5 MB**. Pilot organisation (300 beds) ≈ 1.5 GB; largest ≈ 100 GB. Expense receipts add <10 %.
- Phone photos are 2–4 MB and scanned PDFs are usually < 3 MB.

**Decision:** private S3 (ADR-011), with direct browser upload (the bytes never hit the
6 MB-limited app). **`MAX_UPLOAD_BYTES = 5 MB`**: it fits every real document, bounds abuse,
and stays under the platform limit in case a fallback path ever proxies bytes. Allowed
types: PDF, JPEG, PNG, WebP.

## 2.7 Email volume and send rate

- Per resident per month: invoice issued + ≤ 2 reminders + receipt ≈ **4 emails**. Largest
  organisation ≈ 68,000/month; platform ≈ 340,000/month ≈ **US$34/month** at SES pricing.
- A reminder wave for 17,000 residents at an SES quota of ~14 emails/s takes ≈ 20 minutes.

**Decision:** SES behind the `Mailer` seam. The outbox dispatcher is rate-limited to
**`MAIL_MAX_PER_SECOND = 10`** (below the starting quota) and spread across runner calls.
Reminders are scheduled by due date, not sent in one burst. In-app notifications are the
primary channel; email is best effort with delivery status (F13.2).

## 2.8 Holds, sessions and other time windows

| Window | Value | Reasoning | Decision |
|---|---|---|---|
| Bed hold expiry | 48 h default (per property) | Covers a weekend document check; short enough not to block vacancy | `HOLD_HOURS` policy, lazy expiry (P39) |
| Invite link validity | 7 days | Residents complete onboarding within a week | Single-use, hashed token |
| Session lifetime | 7 days, sliding; 12 h for privileged roles | Staff use shared office devices | Configured in the auth library |
| Login attempts | 5 per 15 min per account + IP | Stops online guessing without locking out real users | Auth library rate limiter |
| OTP | 6 digits, 10 min validity, 3 attempts | Brute-force odds 3 / 10⁶ per code | Email OTP (A7) |
| Presigned upload/download URL | 5 min / 60 s | Long enough to upload or start a download; too short to share usefully | Storage adapter |
| Job retries | 5 attempts, exponential backoff from 30 s | Rides out a provider outage of ~15 min | Job runner |

## 2.9 Lists, exports and imports

- Lists: rendering > 100 table rows hurts on phones (PRD §11, 320 px). **Decision:**
  `PAGE_SIZE = 20`, `MAX_PAGE_SIZE = 100`. The occupancy board renders per block or floor
  (≤ ~300 beds per view).
- Exports: up to all invoices of a year for the largest organisation ≈ 204,000 rows ≈ ~20 MB
  XLSX. Amplify doesn't document an SSR response-size limit, so a large streamed response is a
  risk. **Decision:** every export is generated **as a job into S3** and downloaded through a
  presigned link, using one code path for every size, and capped at **`EXPORT_MAX_ROWS =
  250,000`**.
- Imports: the largest initial migration is 20,000 residents. Parsing 20,000 rows needs ≈
  20–40 MB of memory and validates in seconds with batched lookups (1 query per 1,000 rows).
  **Decision:** the file (≤ 5 MB) goes to S3, then dry run and commit run as jobs in
  **1,000-row chunks**, capped at **`IMPORT_MAX_ROWS = 25,000`**.

## 2.10 Maker-checker threshold

- Typical PG/hostel rent is ₹5,000–15,000/month; deposits are 1–2 months' rent, so typical
  refunds are ₹5,000–30,000.
- A threshold below typical refunds would force a second approver on almost every checkout,
  which a one-owner PG can't satisfy.

**Decision:** settlements and adjustments always pass through an approval step (F10.2). A
**different** approver is required only **at or above `APPROVAL_THRESHOLD_PAISE` = ₹25,000**
(the env value is the default; each organisation can change it in settings). Confirmed in
grilling Q5, together with the 48 h hold (§2.9) and the −3d / due / +3d reminder schedule. An organisation with a single privileged user can still
operate below the threshold.

## 2.11 Summary

| Number | Value | Design consequence |
|---|---|---|
| Rows/year, largest org | ~4.3 M | One Postgres, tenant-first indexes; audit partition at 50 M rows |
| Dashboard cost | < 200 ms at 20k beds | Live aggregates, no cache/counters |
| Cycle run, largest org | ~51 s unchunked | Job, 500-resident chunks, 40 s per runner call |
| Peak connections | 10–25 | Pool of 3 per instance; RDS Proxy at 70 % of max |
| Storage per resident | ~5 MB | Private S3, direct upload, 5 MB cap |
| Emails/month, platform | ~340k (~US$34) | SES, outbox at 10/s |
| Export size, largest | ~204k rows | Exports as jobs into S3, cap 250k rows |
| Import size, largest | 20k rows | Jobs in 1,000-row chunks, cap 25k rows |
| Refund size | ₹5k–30k | Second approver above ₹25,000 |

**Configured defaults derived here:** `JOB_BATCH_SECONDS=40`, `BILLING_CHUNK_SIZE=500`,
`DB_POOL_MAX=3`, `MAX_UPLOAD_BYTES=5242880`, `MAIL_MAX_PER_SECOND=10`, `PAGE_SIZE=20`,
`MAX_PAGE_SIZE=100`, `EXPORT_MAX_ROWS=250000`, `IMPORT_MAX_ROWS=25000`,
`IMPORT_CHUNK_SIZE=1000`, `APPROVAL_THRESHOLD_PAISE=2500000`, `HOLD_HOURS=48`.
