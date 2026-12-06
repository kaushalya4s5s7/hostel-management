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

---

## 10.8 Deployment & DevOps decisions (for cloud/DevOps review)

This section collects every deployment, cloud and operations decision in one place, so that
someone with DevOps or cloud expertise can review it. Each entry gives **what was chosen,
why it was chosen for the submission, its risks and compensating controls, the trigger to
change it, and exactly where and how to change it.**

### 10.8.1 Database network exposure (ADR-002, decided by the human in grilling, 2026-12-06)

**Decision.** Stage 0 (submission and pilot) uses **Amazon RDS for PostgreSQL 16 in
`ap-south-1` with a public endpoint**, protected by enforced TLS, strong credentials and a
least-privilege application role. It is *not* placed in private subnets yet.

**Why for the submission.**
| Reason | Detail |
|---|---|
| Platform constraint | Amplify Hosting compute reaches a private VPC only through a network connector whose subnets need a **NAT gateway** route; an internet-gateway route doesn't work (AWS docs, doc 07 §7.12) |
| Cost | A NAT gateway costs ~US$30+/month plus data processing, for a demo/pilot with no real tenant data |
| Time-to-value and moving parts | No VPC, subnets, route tables, NAT or connector to build and debug before the product works end to end |
| Data at risk today | Demo/pilot data only (ADR-017 demo organisation); no real residents' identity documents (those live in private S3 anyway, ADR-011) |
| Reversibility | Moving private is an in-place change with **no data migration** (see "How to change") |

**Risks and compensating controls (all required at Stage 0).**
| Risk | Control |
|---|---|
| DB port reachable from the internet (Amplify egress IPs aren't fixed, so the security group can't be narrowed to them) | `rds.force_ssl = 1`; clients use `sslmode=verify-full` with the RDS CA bundle; no default `postgres` superuser used by the app |
| Credential guessing | Long random passwords (≥ 32 chars) in **Secrets Manager**, never in the repo; the app role `app_rw` has DML on app tables only; the migration role is used only by CI/deploy (ADR-005) |
| Credential leak | Rotation procedure documented in the README; secrets scoped per environment; no secrets in logs |
| Data loss | Storage encryption (KMS); automated backups 7 days + point-in-time recovery; deletion protection on; restore drill in the release checklist |
| Undetected attack | `log_connections` / failed-auth logging to CloudWatch with an alarm on spikes; Performance Insights on |
| Unpatched engine | Auto minor-version upgrades in a maintenance window |

**Trigger to change (whichever comes first).**
1. Before the **first real (non-demo) tenant's data** is stored.
2. Any paying customer, security questionnaire, or compliance requirement asking for private
   network isolation.
3. A security alarm showing sustained probing of the DB endpoint.

**How to change (no data migration).**
1. Create private subnets (≥ 2 AZs) with a route to a **NAT gateway** in the RDS VPC (CDK
   `infrastructure` stack).
2. Create an **Amplify network connector** for the app on those private subnets, with a
   security group that allows outbound 443 and 5432.
3. Modify the RDS instance: `PubliclyAccessible = false`; set the DB security group's inbound
   5432 rule to **only** the connector's security group.
4. Redeploy the Amplify app (the connector applies on the next deploy); verify `/api/ready`.
5. Remove the public inbound rule. No connection string change is needed if the RDS endpoint
   hostname is kept.

**Where the decision lives:** ADR-002 (doc 08), doc 06 §6.3 (accepted SPOF/risk), doc 06 §6.4
(trigger), this section, `docs/tech-debt.md` (tracked item).

### 10.8.2 Other deployment and DevOps decisions (summary for reviewers)
| Decision | Choice | Why | Change trigger / where |
|---|---|---|---|
| Hosting | Amplify Hosting SSR, `ap-south-1` (ADR-015) | Managed Next.js on AWS, with SES/S3/SQS next to it; data in India | > 60 s requests, > 6 MB bodies, WebSockets, cost at scale → ECS Fargate (doc 06 §6.4) |
| Edge | Amplify CloudFront + AWS WAF rate rules; no nginx (ADR-012) | Every edge responsibility already has an owner | Self-hosting on EC2 → ALB/nginx |
| Jobs | DB queue + EventBridge Scheduler → Lambda → `/api/jobs/run` (ADR-010) | No queue infrastructure at pilot volume; transactional outbox | Backlog > 10 min → SQS + Lambda workers |
| Files | Private S3, presigned POST/GET (ADR-011) | Bytes never touch compute; 6 MB limit irrelevant | Malware scanning → GuardDuty for S3 |
| Email | SES, verified domain, DKIM | AWS-native; ~US$34/month at platform scale (doc 02 §2.7) | Production access requested before go-live |
| Secrets | Amplify environment secrets / Secrets Manager; Zod-validated env at boot | No secrets in the repo; fail fast on misconfiguration | — |
| DB availability | Single-AZ + backups/PITR | Pilot; data protected, downtime accepted | Uptime SLO → Multi-AZ (one setting) |
| Connections | Pool max 3 per instance (doc 02 §2.5) | Serverless fan-out vs `max_connections` | > 70 % of max → RDS Proxy |
| Observability | CloudWatch logs (JSON, request id), alarms: 5xx rate, job backlog, DB connections, failed DB auth | Enough to operate a pilot | X-Ray tracing at Stage 1 |
| CI/CD | GitHub Actions runs `scripts/verify.sh` (Postgres service) on every push/PR; Amplify deploys `main` after CI passes; migrations run as a deploy step with the migration role | One definition of done everywhere (METHODOLOGY §0) | — |
| Infrastructure as code | AWS CDK (TypeScript) for S3, SES, Scheduler + Lambda, WAF, alarms, RDS (feature `release`) | Reviewable, repeatable environments | — |
| Rollback | Amplify redeploys a previous build; migrations are additive (expand/contract) so the old build still runs | Safe rollback without restoring data | Destructive migration → two-step expand/contract |
