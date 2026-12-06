# 10. Production Architecture: from a pilot to a large portfolio

System level: client → edge → compute → data. Docs 04–06 cover the detailed design inside
"compute". Guiding principle: **spend on the paths users feel; accept cheaper, slower or
eventually consistent behaviour on the paths they don't.**

## 10.1 Latency budget (server-side p95)

| Path | Frequency | User feels it? | Budget | How we hit it |
|---|---|---|---|---|
| Session + context + authorise | Every request | Indirectly | < 30 ms | Indexed session lookup; one membership query; matrix in memory |
| Dashboard (command centre) | High (staff home) | **Yes** | < 2 s (N1), target < 500 ms | Live aggregates on tenant-first + partial indexes (doc 02 §2.3) |
| Occupancy board | High | **Yes** | < 500 ms | One property/block at a time; indexed bed + stay scan |
| Lists (residents, invoices, tickets) | High | **Yes** | < 300 ms | Indexed, paginated (max 100), stable order |
| Resident portal home | High (residents) | **Yes, on mobile** | < 500 ms | Own records only; small queries; server-rendered |
| Record payment / assign bed / check-in | Medium | **Yes** | < 500 ms | Short transactions; constraints instead of extra reads |
| Online payment confirmation | Medium | Yes (waiting screen) | Webhook processed < 1 s | Event insert + one transaction; the portal polls payment status |
| File upload/download | Medium | Yes (largest payload) | Network-bound | Direct to/from S3; the app only signs URLs |
| Cycle run, import, export | Low (monthly / one-off) | Progress only | Minutes are fine | Jobs, chunked, progress shown |
| Reminders, emails, late fees | Background | No | Minutes are fine | Scheduler + outbox |

## 10.2 Trade-offs deliberately accepted

| We accept… | …instead of paying for… | Why it's acceptable |
|---|---|---|
| Jobs start within ≤ 5 min (scheduler) unless an action kicks the runner | A queue + always-on workers | Billing, reminders and exports aren't interactive; user actions kick the runner immediately |
| A rare duplicate email after a crash between send and mark | Exactly-once delivery machinery | Harmless; money operations are exactly-once via constraints |
| Live aggregates instead of precomputed dashboards | Materialised views + invalidation | < 200 ms at the largest size (doc 02 §2.3) |
| Single-AZ DB at the pilot | Multi-AZ from day one (~2× DB cost) | Backups + PITR protect data; Multi-AZ is one setting when uptime SLOs bind |
| Public TLS-only DB endpoint at the pilot | NAT gateway (~US$30+/month) + private subnets | Strong credentials + TLS; moving to private is a planned trigger (doc 06 §6.4) |
| Application-layer tenant isolation without RLS | RLS plumbing in every request | One choke point + generated cross-tenant tests; RLS is the first hardening step |
| Simulated/test-mode payments | A live merchant account | KYC is outside the assignment; the adapter makes live mode a configuration change |
| Email + in-app only | WhatsApp/SMS providers | Channel interface ready; provider approval out of scope |

## 10.3 Stage 0: pilot (what we build)

**Assumptions:** ≤ 1,000 organisations, ≤ 100,000 beds total, largest org 20,000 beds, peak
~50 requests/s (doc 02).

```
Browser ─► Amplify (CloudFront + WAF) ─► Next.js SSR compute (Node 24, ap-south-1)
                                            ├─► RDS PostgreSQL 16 (single-AZ, TLS, backups + PITR)
                                            ├─► S3 (private documents, exports)
                                            ├─► SES (email)
                                            └─► Payment provider (simulated | Razorpay test)
EventBridge Scheduler ─► Lambda ─► /api/jobs/run      CloudWatch logs + alarms (errors, 5xx, job backlog, DB connections)
```
Cost (order of magnitude): Amplify build/compute usage + RDS `db.t4g.micro` + S3/SES pennies
→ tens of US$/month at pilot scale.

## 10.4 Stage 1: production HA (real tenants, uptime SLO)

**Trigger:** the first paying tenants, or a 99.9 % SLO commitment (N9).

Changes: RDS **Multi-AZ** + **RDS Proxy**; RDS moved to **private subnets** with the Amplify
network connector (+ NAT); **Postgres RLS** enabled; **SQS + Lambda** workers for jobs;
GuardDuty malware scanning on the documents bucket; WAF managed rule groups; SES
dedicated configuration set with bounce/complaint handling via SNS. Seams: connection string,
`JobRunner`, storage adapter: no business code changes.

## 10.5 Stage 2: large portfolios

**Trigger:** report/export load affects interactive p95; the audit table passes 50 M rows; many
orgs at 10k+ beds.

Changes: a **read replica** for reports/exports; monthly **partitioning** of `audit_log`
(and `ledger_entries` if needed); per-org **summary tables** refreshed by jobs for the
dashboard; keyset pagination on the largest lists.

## 10.6 Stage 3: national scale / enterprise

**Trigger:** data beyond one primary's comfortable size, enterprise isolation demands, or
regional requirements.

Changes: **shard by `org_id`** (every index already starts with it), or a dedicated database
per enterprise tenant; compute on **ECS Fargate** where Amplify limits bind (> 60 s, > 6 MB,
WebSockets); multi-region DR with cross-region snapshot copies.

## 10.7 Summary

Stage 0 is one Next.js app on Amplify with one Postgres, S3, SES and a scheduler. Every later
stage is triggered by a measured number, and each change lands behind a seam that already
exists, so scaling is configuration and infrastructure work, not a rewrite.
