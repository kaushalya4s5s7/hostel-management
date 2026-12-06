# Tech debt and next steps

The handoff file. An agent or developer starting fresh reads this after `AGENTS.md` to know
what is unfinished, what is deliberately deferred, and what would trigger doing it. Close an
item by removing it here and noting the commit in the feature's progress.md.

## Pick up here (in order)

1. **Feature 0 `foundation`, Phase 4:** build the next ticket (`python3 scripts/plan.py next
   docs/plans/foundation`), one per context with `/slice`.
2. After the last ticket: `spec-reviewer` and `evaluator`, then the retro.
3. The walking-skeleton deploy in `foundation` needs from the human: an AWS account with
   `ap-south-1` enabled (`aws sts get-caller-identity` works) and a GitHub repository (private for now, public before submission).

## Deferred by design (each has a trigger)

| ID | Deferred | Impact today | Do it when (trigger) | Where |
|---|---|---|---|---|
| TD1 | RDS has a public, TLS-only endpoint (no private subnets/NAT) | Port reachable from the internet; mitigated by TLS, strong secrets, least-privilege role, alarms | Before the first real (non-demo) tenant's data, a security questionnaire, or sustained probing | ADR-002, doc 10 §10.8.1 (5-step procedure, no data migration) |
| TD2 | Jobs run on a DB queue + scheduled runner, not SQS workers | Jobs start within ≤ 5 min unless an action kicks the runner | Queued jobs older than 10 min, or the runner hits its 40 s budget 3 calls in a row | ADR-010, doc 06 §6.4 (`JobRunner` seam) |
| TD3 | No RDS Proxy | Pool max 3 per instance caps fan-out | DB connections > 70 % of max | doc 02 §2.5, doc 06 §6.4 |
| TD4 | Single-AZ RDS | Downtime during an AZ failure (data safe: backups + PITR) | First paying tenants or a 99.9 % SLO | doc 10 §10.4 |
| TD5 | No malware scanning of uploads | Type/size/magic-byte checks only; downloads are attachment + nosniff | Real residents' documents stored | doc 06 §6.6 (GuardDuty Malware Protection for S3) |
| TD6 | WAF has rate rules only | No managed rule groups | Before public launch beyond the demo | doc 06 §6.6 |
| TD7 | SES without DMARC enforcement or SNS bounce handling | Bounces visible per delivery row only | Production email volume | doc 06 §6.6, doc 10 §10.4 |
| TD8 | Cache Components / partial prefetching off | Every authenticated page renders dynamically | Dashboard p95 > 2 s at the largest org | ADR-019 (per-tenant cache keys) |
| TD9 | Live payments | Simulated + Razorpay test mode only; live keys refused at boot | Merchant KYC done | ADR-009 (per-org credentials or Razorpay Route) |
| TD10 | WhatsApp/SMS channels | In-app + email only | Business account and template approval | doc 01 §1.4 (channel interface) |
| TD11 | No distributed tracing | Logs carry the request id; no X-Ray | Stage 1 | doc 10 §10.8.2 |
| TD12 | Read replica, audit/ledger partitioning, summary tables | Live aggregates on the primary | Report load affects interactive p95; `audit_log` > 50 M rows | doc 10 §10.5 |
| TD13 | Field-level encryption for sensitive data | No health/safeguarding data in Phase 1 | Phase 2 safeguarding features | doc 06 §6.6 |
| TD14 | Formal DPDP review | No compliance claim is made | Before onboarding real tenants (PRD §13: counsel required) | doc 06 §6.6 |

## Known debt (to fix)

None yet.
