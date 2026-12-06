# 6. Failure Modes, Single Points of Failure, Scaling

## 6.1 Durability rules (one per data class)

| Data class | Rule | Write ordering it implies |
|---|---|---|
| **Money** (invoices, payments, ledger, refunds) | *History is never rewritten. A correction is a new entry; a lost write is unacceptable; a duplicate is unacceptable.* | Unique keys make every write idempotent; ledger/audit/issued invoices are append-only (triggers); money moves only inside one transaction |
| **Documents** | *An orphaned object in S3 is acceptable; a row pointing at a missing object is not.* | Upload object → confirm (HEAD) → mark the row `uploaded`; delete = mark the row archived → lifecycle/sweep removes the object later |
| **Side effects** (email, notifications) | *Nothing is sent for a transaction that rolled back; a retry never sends twice.* | Outbox rows written in the transaction; dispatched after commit with dedup keys |
| **Allocation** | *A bed is never held by two active stays.* | Exclusion constraint; old stay closes only in the same transaction that opens the new one |

| Step | Order | If it crashes midway |
|---|---|---|
| Upload | presign → PUT to S3 → confirm row | Object without a confirmed row: an orphan, expired by the S3 lifecycle (1 day). No data loss |
| Payment webhook | store event → transition payment → allocations + ledger → 200 | Rolled back: the provider retries; the event row exists but is unprocessed, and the handler resumes it |
| Cycle chunk | one transaction per 500 invoices | Rolled back: the next runner call redoes the chunk; `ON CONFLICT DO NOTHING` skips finished ones |
| Refund | lock settlement → insert refund (unique) → ledger | Rolled back: nothing recorded; a retry succeeds once |
| Email | outbox row committed → runner sends → mark sent | Crash after send but before mark: possible one duplicate email (accepted, at-least-once); provider message id logged |

## 6.2 Failure catalogue

| Failure | Effect | Handling |
|---|---|---|
| Two staff assign the same bed concurrently | Double allocation | Exclusion constraint → one winner, the other gets `BED_UNAVAILABLE` (doc 05 §5.1) |
| Double click / network retry on a payment form | Duplicate payment | `idempotencyKey` unique → the existing payment is returned |
| Provider sends the same webhook twice | Duplicate payment | `UNIQUE(provider, event_id)` → no-op |
| Webhooks arrive out of order (failed after succeeded) | Payment regresses | State machine ignores illegal transitions; event stored for audit |
| Forged webhook | Fake payment | HMAC verification, constant-time; 401; alert on repeated failures |
| Payment provider down | Residents can't pay online | `startOnlinePayment` returns `PROVIDER_UNAVAILABLE`; offline recording continues (P19); pending orders reconciled by polling later |
| Cycle run interrupted (timeout/crash) | Partial invoices | Chunked transactions + unique per period; the next runner call resumes |
| Cycle run started twice | Duplicate invoices | Unique `cycle_runs(property, period)` + unique invoice per resident per period |
| Scheduler misses runs, or two runner calls overlap | Reminders late / double processing | Correctness doesn't depend on the scheduler (lazy expiry, P39); jobs are leased (`SKIP LOCKED` + `locked_until`), so overlapping calls never process one job twice; the next run catches up |
| Job handler keeps failing | Work silently stuck | 5 retries with backoff → `dead`, visible in the admin view + an error log alarm |
| SES rejects or bounces | Resident never gets the email | Delivery row `failed`/`bounced` visible to staff (F13 AC); the in-app notification still exists |
| SES sandbox still active in production | Emails to unverified addresses fail | Release checklist: production access requested before go-live; failures visible |
| S3 upload abandoned | Orphan object | Lifecycle rule expires unconfirmed uploads; no row points at it |
| Oversized or wrong-type upload | Storage abuse / XSS risk | Presign refuses (type/size); confirm re-checks size, type and magic bytes; downloads are attachment + nosniff |
| SSR request exceeds 60 s | 504 to the user | Long work is always a job (doc 02 §2.4); reports and exports go to S3 |
| `proxy.ts` exceeds ~10 s | 500 | It does no I/O (header + cookie check only) |
| DB unavailable | App errors | `/api/ready` → 503 naming `database`; generic error page with a retry; RDS automated failover when Multi-AZ (Stage 1) |
| DB connection exhaustion | Errors under load | Pool max 3 per instance (doc 02 §2.5); alarm at 70 %; RDS Proxy trigger |
| Slow query | p95 breach | Tenant-first indexes; `statement_timeout = 10 s`; query-plan tests for hot paths |
| Bad or missing configuration | Insecure or broken boot | Zod env validation fails at startup with a clear message (P25) |
| Leaked secret | Account takeover / forged webhooks | Secrets only in Amplify env / Secrets Manager; rotation procedure in the README; no secrets in logs |
| Cross-tenant access attempt (IDOR) | Data leak | Scoped queries + `authorize()`; 404; generated matrix tests; RLS returns nothing even if a filter is missed (doc 05 §5.5) |
| Tenant setting leaks across pooled connections | Wrong tenant's rows | `set_config(..., true)` is transaction-local; every query runs inside `withTenant`; a test reuses one connection across two orgs |
| Revoked staff still has a session | Unauthorised access | Revocation deletes session rows; the next request is unauthenticated (F14.2) |
| Credential stuffing / OTP brute force | Account takeover | Rate limits stored in the DB so they hold across instances (doc 02 §2.8, doc 07 §7.10), MFA for privileged roles, WAF rate rules |
| Clock or timezone edge (month end, DST-free IST, leap year) | Wrong proration/due dates | `Clock` injection, `date` columns in the property timezone, boundary tests (Feb 28/29, 30/31-day months) |
| Migration fails during deploy | Broken release | Migrations are additive and run before traffic switches; the failed deploy keeps the old version live; restore from snapshot as last resort |
| Data loss / corruption | Lost records | RDS automated backups + PITR (RPO ≤ 5 min in practice, N10 target 1 h); restore drill documented |
| Trace one user's failing request | Slow diagnosis | `X-Request-ID` in the response, logs and audit rows |

## 6.3 Single points of failure accepted at Stage 0

| SPOF | Why accepted | Seam that removes it |
|---|---|---|
| Single-AZ RDS instance | Pilot scale; automated backups + PITR cover data loss, not downtime | Multi-AZ toggle (configuration); RDS Proxy |
| Single region (`ap-south-1`) | India-only product; data residency preferred | Cross-region snapshot copy; Stage 3 regional deployment |
| One payment provider | Pilot | `PaymentProvider` interface; offline payments always work |
| DB-backed job queue | Volume far below DB capacity (doc 02) | `JobRunner` interface → SQS |
| Publicly reachable RDS endpoint (TLS, strong credentials) | Avoids the NAT gateway for the pilot (ADR-002) | Move to private subnets + Amplify network connector |

## 6.4 Scaling path, in order of what breaks first

| Trigger (measured) | Change | Seam already in place |
|---|---|---|
| DB connections > 70 % of max | RDS Proxy; larger instance class | Connection string only |
| Queued jobs older than 10 min, or the runner hits its 40 s budget 3 calls in a row | SQS + Lambda workers | `JobRunner` interface; idempotent handlers |
| Dashboard p95 > 2 s at the largest org | Per-org materialised summaries refreshed by jobs; re-enable Cache Components with per-tenant keys | Metrics module (doc 05 §5.10) |
| Reports/exports slow the primary | Read replica for the reports module | Reports read through their own query builders |
| `audit_log` > 50 M rows | Monthly partitions; archive old partitions to S3 | Append-only table, `created_at` in its indexes |
| A real tenant beyond the demo/pilot | Private RDS (doc 10 §10.8.1) | Connection string unchanged |
| Requests needing > 60 s / > 6 MB, WebSockets, or custom runtime | Move compute to ECS Fargate (or EC2 + ALB) | Platform-independent code; adapters (SYSTEM-DESIGN A4) |
| Data larger than one DB | Shard by `org_id` | Every index starts with `org_id` |

## 6.5 Security gaps closed at Stage 0

- Server-side authorisation on every action/route; deny by default; 404 for foreign ids.
- Tenant isolation in two layers: scoped queries + Postgres RLS (forced, fail-closed, no bypass role).
- Revocable DB sessions; MFA for privileged roles; rate-limited auth and OTP.
- Private S3 with short-lived presigned URLs; type/size/magic-byte checks; attachment + nosniff.
- Signed webhooks; no card data stored; provider confirmation only.
- Append-only ledger and audit protected by triggers; maker-checker for large refunds/adjustments.
- Security headers: CSP (nonce-based), HSTS, `X-Content-Type-Options`, `Referrer-Policy`,
  `frame-ancestors 'none'`; cookies Secure/httpOnly/SameSite.
- No full identity numbers stored (last 4 only); PII masked in logs.
- Secrets only in platform env / Secrets Manager; `.env*` never committed.

## 6.6 Security gaps noted, not built (in `docs/tech-debt.md`)

- Private RDS + NAT.
- Malware scanning of uploads (S3 + GuardDuty Malware Protection).
- Field-level encryption for future health/safeguarding data (Phase 2).
- Formal DPDP review (PRD §13: counsel required; no compliance claim).
- WAF managed rule groups beyond rate limiting; SES DMARC policy hardening.
