---
type: spec
feature: release
status: draft
owner: human
approved_on:
plan: docs/plans/release/
adrs: [ADR-002, ADR-010, ADR-012, ADR-015, ADR-017, ADR-021, ADR-023, ADR-024]
requirements: [N9, N10, N12, N13, N14, A1, A2]
---

# Spec: Release

## Problem and why now
The app has been deployed from `main` since feature 0, but the production environment is
still Stage 0 by hand: nothing calls `POST /api/jobs/run` (KD80), so late fees, retried mail
and reminders wait for a person's request; the demo organisation is restored only by a deploy
(TD23) and keeps visitors' changes; there is no edge firewall (TD6), no alarm (TD15), no SSR
log (TD17), one day of backups (TD19), SES still in the sandbox (200 mails a day, 1 per second),
and no test has ever driven the live URL beyond `scripts/smoke.sh`. The README says "Demo
accounts and the full configuration table are added as features land". Evaluators open the
live link first.

This is fixed when every AWS resource of doc 10 §10.3 exists with the shape below (shown to the
human before it is created), jobs run every 5 minutes without anyone, the demo resets itself
every night, the README lets a stranger understand, run and test the product, the full
end-to-end suite passes against the live URL as every demo role, and the final reviews have no
open blocker.

## Scope
- **In:**
  - the remaining AWS resources and changes to existing ones (table below), each presented to
    the human as its exact shape and cost before creation;
  - the scheduled demo reset and the purge of demo mail (TD23, TD16);
  - README completeness and a test that keeps the configuration table equal to `env.ts`;
  - a live end-to-end suite (Playwright) and an extended smoke script against the live URL;
  - a restore drill (N10) and the external uptime check (N9);
  - final reviews: the evaluator per feature on the live app, a security review, an
    accessibility pass, and the go/no-go checklist;
  - the release tag on `main`.
- **Out (explicitly):**
  - Stage 1 changes (doc 10 §10.4): Multi-AZ, RDS Proxy, private subnets and NAT (TD1, TD3,
    TD4), SQS workers (TD2), GuardDuty malware scanning (TD5), X-Ray (TD11);
  - SES bounce and complaint handling through SNS (TD7, TD92) and a custom mail domain with
    DKIM/DMARC (TD170);
  - a custom domain for the app (the Amplify domain is the live link);
  - Amplify access logs (TD22 stays: they are generated on demand only);
  - rewriting the Stage 0 resources (RDS, S3, Secrets Manager, SES identity, Amplify app, IAM
    roles) as code: they stay CLI-made and documented; only new resources are code (TD18
    narrowed, see D2);
  - features 6, 7, 9, 10, 12 themselves: release runs after them and checks them live.

## Behaviour (what, not how)

### AWS resources (account `ap-south-1`, app `d1szi60yyemdty`)
What exists today (read-only checks, 2026-12-07): RDS `hostel-db` (PostgreSQL 16,
`db.t4g.micro`, encrypted, deletion protection, public TLS-only endpoint, backup retention
**1 day**, Performance Insights **off**, `postgresql` log export on); S3
`hostel-mgmt-docs-453722413402` (SSE-S3, public access blocked, CORS POST from the app origin,
**no lifecycle rule**, versioning off); Secrets Manager `hostel/prod/{migration-url,
database-url, better-auth-secret, job-runner-secret}`; SES (email-address identities, sending
on, **sandbox**: 200 per day, 1 per second); Amplify app (`WEB_COMPUTE`, branch `main`,
service role `hostel-amplify-service`, compute role `hostel-amplify-compute` with S3 and
`ses:SendEmail`; env `DEMO_MODE=true`, `MAIL_FROM`); **no** schedule, Lambda, web ACL, alarm,
SNS topic or Amplify log group; a zero-spend budget.

**To create** (each shown to the human as this table row plus the generated template or command,
with its monthly cost, before anything is created; nothing is created by an agent without that
approval):

| # | Resource | Exact shape | Closes |
|---|---|---|---|
| R1 | Lambda `hostel-jobs-trigger` | Node.js (newest Lambda LTS runtime, no dependencies, global `fetch`), 128 MB, timeout 55 s, reserved concurrency 2; env `TARGET_ORIGIN=https://main.d1szi60yyemdty.amplifyapp.com`, `SECRET_ID=hostel/prod/job-runner-secret`; input `{"path": "/api/jobs/run" \| "/api/demo/reset"}` (any other path refused); POSTs with `Authorization: Bearer <secret>` (secret read once per cold start), logs status, `processed` and `remaining` as JSON and an embedded metric `Hostel/Jobs/Remaining`; a non-2xx answer fails the invocation | KD80 |
| R2 | IAM role `hostel-jobs-trigger` | Trust `lambda.amazonaws.com`; `secretsmanager:GetSecretValue` on `hostel/prod/job-runner-secret-*` only; logs to its own group | — |
| R3 | Log group `/aws/lambda/hostel-jobs-trigger` | Retention 30 days | — |
| R4 | Scheduler group `hostel`, schedule `hostel-jobs-run` | `rate(5 minutes)`, flexible window off, target R1 with `{"path":"/api/jobs/run"}`, retry attempts 0 (the next tick retries), state enabled | KD80 |
| R5 | Schedule `hostel-demo-reset` | `cron(30 21 * * ? *)` (03:00 IST), time zone UTC, target R1 with `{"path":"/api/demo/reset"}`, retry attempts 2 | TD23 |
| R6 | IAM role `hostel-scheduler-invoke` | Trust `scheduler.amazonaws.com` (condition: this account); `lambda:InvokeFunction` on R1 only | — |
| R7 | WAF web ACL `hostel-edge` | Scope CLOUDFRONT (us-east-1), associated with the Amplify app (Amplify firewall); default allow; rules in order: AWS IP reputation list (block); AWS known bad inputs (block); AWS common rule set (count for 7 days, then block, with `SizeRestrictions_BODY` excluded because uploads go to S3 and actions are small); rate rule per IP 2,000 requests / 5 min (block); rate rule per IP 100 / 5 min scoped down to `/api/auth/` and `/sign-in` (block); CloudWatch metrics on, sampled requests on | TD6 |
| R8 | SNS topics `hostel-alerts` (ap-south-1) and `hostel-alerts-edge` (us-east-1, for the uptime alarm: an alarm notifies a topic in its own region) | One email subscription each to the operator address the human gives (confirmed by them); encryption with the AWS-managed key | TD15 |
| R9 | CloudWatch alarms → R8 | `hostel-5xx` (Amplify `5xxErrors` ≥ 10 in 5 min); `hostel-jobs-trigger-errors` (R1 `Errors` ≥ 1 in 3 of 3 periods of 5 min); `hostel-jobs-backlog` (`Hostel/Jobs/Remaining` ≥ 1 in 6 of 6 periods of 5 min: TD2's trigger); `hostel-db-cpu` (CPU > 80 % for 15 min); `hostel-db-storage` (free storage < 2 GiB); `hostel-db-connections` (> 60 for 10 min, about 70 % of `db.t4g.micro`'s limit, TD3's trigger); `hostel-db-auth-failures` (metric filter on `/aws/rds/instance/hostel-db/postgresql` for `password authentication failed`, ≥ 20 in 5 min); `hostel-uptime` (R10 status < 1 for 2 of 2 minutes, us-east-1) | TD15, N12 |
| R10 | Route 53 health check `hostel-ready` | HTTPS `main.d1szi60yyemdty.amplifyapp.com:443/api/ready`, interval 30 s, failure threshold 3, search string `"database":"ok"`, latency graphs off | N9 |
| R11 | Budget `hostel-monthly` | Monthly cost, USD 30, alerts at 80 % actual and 100 % forecast to R8 (the zero-spend budget stays) | — |

**To change** (existing resources; each change shown as the exact AWS CLI command first):

| # | Resource | Change | Closes |
|---|---|---|---|
| C1 | RDS `hostel-db` | Backup retention 7 days (if the account plan refuses, as it did before, record the refusal in TD19 and ask the human about the plan); Performance Insights on (7 days, free tier); copy tags to snapshots | TD19, TD15 |
| C2 | S3 bucket | Lifecycle: abort incomplete multipart uploads after 1 day (whole bucket). Versioning stays off: purge must really delete (ADR-024) | TD100 (its bucket rule) |
| C3 | SES | Production access (request already filed 2026-12-07): verified when `ProductionAccessEnabled` is true; then `MAIL_MAX_PER_SECOND` set to at most the account's `MaxSendRate` | — |
| C4 | Amplify SSR logs | Make the SSR compute write to `/aws/amplify/d1szi60yyemdty` (the documented role or setting; found by reading the Amplify docs, not by trial in production), retention 30 days | TD17 |
| C5 | Amplify environment | `MAIL_MAX_PER_SECOND` (C3); nothing else secret goes into the console | — |

### Jobs in production (ADR-010, ADR-023)
- R4 calls `POST /api/jobs/run` every 5 minutes through R1. The route is unchanged.
- The answer's `remaining` becomes the backlog metric; the alarm fires after 30 minutes of
  backlog.

### Demo reset (ADR-017, A1) **[added]**
- **Route** `POST /api/demo/reset`:
  - `Authorization: Bearer <JOB_RUNNER_SECRET>`, compared in constant time; a wrong or missing
    bearer → 401 with nothing done;
  - 404 when `DEMO_MODE` is not `true` or no secret is configured; any other method → 405;
  - works within `JOB_BATCH_SECONDS` and answers 200 `{orgId, slug, retiredOrgId}`.
- **Reset by rotation** (ledger, invoice and audit rows can't be deleted, invariants 2, 3, 6):
  - the current demo organisation is *retired*: its slug becomes
    `demo-hostels-retired-<YYYYMMDD>`, every membership in it is revoked and its subscription is
    closed (the runner and every page skip it), all in one transaction, audited
    `demo.retired`;
  - every session of a demo account is ended;
  - a fresh demo organisation is seeded under the demo slug by the same function as
    `pnpm db:seed-demo` (every feature's demo seed, in order), audited as the seeds already
    are;
  - demo mail in `captured_mail` older than the reset is deleted (TD16);
  - retired demo organisations older than `DEMO_RETIRED_KEEP_DAYS` are purged through the
    platform purge (the demo exception of A104 does not apply to a *retired* demo
    organisation), so they don't pile up.
- **Idempotent:** a second reset on the same day (Scheduler retry) finds the demo seeded after
  today's 00:00 IST and does nothing (`{retiredOrgId: null}`).
- **Concurrency:** a transaction-level advisory lock serialises resets; a deploy's seed and a
  reset never run the same steps at once.
- `pnpm db:seed-demo` stays the deploy step; `pnpm demo:reset` runs the same reset locally.

### README (the evaluator's entry point)
The README has, in this order:
- what the product is, and the **live link**;
- **Try the demo**: the six "Try the demo as …" roles (owner, admin, accountant, warden,
  maintenance, resident) with what each can see and try in two lines, that the demo resets
  every night at 03:00 IST, and that demo accounts can't change passwords or enable two-step
  sign-in (A12);
- **Features**: one bullet per Phase 1 feature (FR-01…FR-17 mapped to features 0–13), each with
  what works and its known limits (linking the tech-debt ids);
- **How to test**: locally (`scripts/verify.sh`, `pnpm test:e2e`), against the live URL
  (`scripts/smoke.sh`, `pnpm test:e2e:live`), and a manual 10-minute tour per role;
- **Run locally**, **Architecture** (link to ARCHITECTURE and doc 10), **How this was built**;
- **Deploy**: every AWS resource (Stage 0 and this feature's), how it was made, and how to
  rotate secrets and restore the database;
- **Configuration**: every key of `src/server/env.ts`, nothing else, with default and meaning;
- **Backups and recovery** (N10), **Data export and account closure** (N14), **Security**
  (how to report, what is and isn't claimed: no compliance claim, TD14).

### Live end-to-end suite
- `pnpm test:e2e:live` runs Playwright with `E2E_BASE_URL` set: no web server, no database
  reset, project `live`, specs in `e2e/live/`.
- It signs in once per demo role (one-click demo sign-in, at most 6 sign-ins per run, within the
  per-address limits) and reuses the session.
- Per feature it drives the main journey as the roles that own it (the PRD §9 journeys):
  board and beds, a resident and their documents page, a hold and a check-in, a cycle run and an
  invoice PDF, a payment and its receipt (feature 6), a notice and settlement (7), a ticket from
  the portal to resolution, an announcement, the dashboard and an export (10), an import
  (12), the plan page, the organisation export.
- It checks refusals: a resident on a staff page, maintenance on finance pages, every role on
  another organisation's slug.
- It writes only inside the demo organisation; it never signs up, never invites a real address,
  and never calls the reset or the runner.
- axe (WCAG 2.2 AA rules) on one page per section, at 320 px and 1280 px.

## Acceptance criteria
Live checks use `BASE=https://main.d1szi60yyemdty.amplifyapp.com` and read-only AWS calls.
- AC1: (approval before creation) For each of R1–R11 and C1–C5, the release progress log holds
  the shape and monthly cost shown to the human and the date of their approval, before the
  resource's creation time (CloudFormation or CLI event time). No resource of this list exists
  without it.
- AC2: (R1–R6, KD80, read-only AWS)
  - `aws scheduler get-schedule --group-name hostel --name hostel-jobs-run` shows `rate(5
    minutes)`, state `ENABLED`, target R1, retry 0; `hostel-demo-reset` shows `cron(30 21 * *
    ? *)`;
  - R1's configuration equals its row (runtime, memory, timeout, concurrency, env keys); its
    role's only data permission is the one secret; R6 may invoke only R1;
  - over the last hour R1 has ≥ 11 invocations, 0 errors, and its logs show 200 answers with
    `remaining`;
  - a job enqueued for "now" in a test organisation (or the demo) runs within 6 minutes without
    any page being opened.
- AC3: (R7, TD6) `aws wafv2 get-web-acl` shows the rules of R7 in order with their actions, and
  the Amplify app's firewall shows `hostel-edge`; sending 150 sign-in requests from one address
  within a minute gets 403 answers from the edge within 2 minutes (WAF counts with a short
  delay), while `GET /` keeps answering 200 from another address.
- AC4: (R8–R10, N9, N12)
  - every alarm of R9 exists with its metric, threshold, periods and the topic as action, and is
    `OK` (or `INSUFFICIENT_DATA` for those without traffic) at release;
  - the subscription to R8 is confirmed;
  - R10 is healthy from every checker region, and `hostel-uptime` alarms when the check fails
    (proved once with the alarm's `set-alarm-state` test, then reset);
  - a request to `BASE` with a known `X-Request-ID` appears in `/aws/amplify/d1szi60yyemdty`
    within 2 minutes (C4, TD17).
- AC5: (C1, N10)
  - `hostel-db` reports backup retention 7 (or TD19 records the refusal and the human's
    decision), Performance Insights on, storage encrypted, deletion protection on;
  - `LatestRestorableTime` is within 15 minutes of now (RPO ≤ 1 h);
  - a restore drill restores to a point in time into `hostel-db-restore-drill` (same class,
    not public, no deletion protection), connects over TLS, counts organisations and audit rows
    equal to production at that time, and is deleted; the log records start, available and
    verified times, and the total is under 4 hours (RTO).
- AC6: (C2, C3) The bucket's lifecycle has the abort-multipart rule; versioning is off; SES
  reports production access with a daily quota ≥ 50,000 (or, while pending, the progress log
  says so and the release is not tagged); `MAIL_MAX_PER_SECOND` ≤ the account's `MaxSendRate`.
- AC7: (demo reset, unit and integration on the test database)
  - `POST /api/demo/reset` with the bearer → 200; a new demo organisation under the demo slug
    holds exactly the seeded data of every feature (the counts of `seedDemo*`); the previous one
    is retired (slug, revoked memberships, closed subscription) with one `demo.retired` audit
    row; demo sessions are gone; demo `captured_mail` before the reset is gone;
  - a visitor's changes (a revoked demo member, a new resident, an extra invoice) are absent
    from the new demo organisation;
  - a second reset the same day does nothing; two concurrent resets produce one rotation;
  - wrong or missing bearer → 401 and nothing changes; `DEMO_MODE=false` or no secret → 404;
    `GET` → 405;
  - a retired demo organisation older than `DEMO_RETIRED_KEEP_DAYS` is purged (files deleted,
    personal columns anonymised, audit kept) and the current demo never is (A104).
- AC8: (live demo, A1) On `BASE/sign-in` the six "Try the demo as …" buttons each open the
  demo organisation as that role; the "Demo data" banner shows; after a reset the demo data are
  back as seeded (checked live the morning after R5 runs).
- AC9: (README) `tests/harness/readme.test.ts`:
  - the configuration table lists exactly the keys of `src/server/env.ts`'s schema (both ways),
    each with a default or "required" and a meaning;
  - the live link equals `BETTER_AUTH_URL` in `amplify.yml`;
  - "Try the demo" names every org role; "Features" has one bullet per feature spec in
    `docs/specs/` that is approved and whose plan is resolved; every command in "How to test"
    and "Run locally" exists in `package.json` or `scripts/`;
  - "Deploy" names every resource R1–R11 and the Stage 0 resources;
  - the "Status" note no longer says demo accounts or the table are "added as features land".
- AC10: (live smoke) `scripts/smoke.sh BASE` additionally checks: `POST /api/jobs/run` without a
  bearer → 401 and `GET` → 405; `POST /api/demo/reset` without a bearer → 401; `/sign-in`
  shows the demo buttons; `/api/ready` reports database and storage `ok`; a signed-out
  `/o/demo-hostels` redirects to sign-in; the security headers as before. It prints
  `smoke: GREEN`.
- AC11: (live E2E, N13) `pnpm test:e2e:live` against `BASE` passes every journey and refusal of
  "Live end-to-end suite" with 0 failures and 0 retries, axe reports no serious or critical
  violation on the checked pages, and the run makes at most 6 demo sign-ins and writes only in
  the demo organisation (its audit rows after the run all belong to it).
- AC12: (final reviews) The release progress log records, each with date, scope and verdict:
  - the `evaluator` agent per built feature spec against `BASE`, every AC checkable from outside
    marked pass or explained;
  - a security review of the whole codebase (tenant isolation, auth, uploads, secrets, headers)
    and of the AWS resources (least privilege, public exposure);
  - an accessibility pass (keyboard, 320 px, screen-reader names) on each role's main pages;
  - the go/no-go checklist (`agent-skills:ship`).
  - Every finding is fixed (with its test) or registered in `docs/tech-debt.md` with a trigger;
    no finding marked blocker is open.
- AC13: (release) `scripts/verify.sh` is GREEN on `main`; the Amplify job of the release commit
  succeeded; `git tag v1.0.0` points to that commit (made by the coordinator with the human's
  approval); the tech-debt "Pick up here" section describes the state after release; PIPELINE
  marks Phase 1 released.

## Edge cases and failure modes
- **Scheduler double fire or a slow run:** the runner's lease and `SKIP LOCKED` make overlapping
  calls safe (ADR-023); R1's reserved concurrency caps fan-out.
- **App down:** R1 fails, the error alarm fires; jobs wait and resume (correctness never depends
  on the scheduler).
- **Secret rotation:** R1 reads the secret at cold start; rotating means updating the secret and
  redeploying the app; the next cold start uses the new value (README rotation steps).
- **Reset during a visitor's session:** their session ends; the next click lands on sign-in with
  the demo buttons.
- **Reset failure half-way:** retire and seed are separate steps; a failed seed leaves the demo
  slug free and the next attempt (Scheduler retry or deploy) seeds it; the demo buttons answer
  "isn't available right now" meanwhile (existing behaviour).
- **WAF false positive:** the common rule set runs in count mode for 7 days; the sampled
  requests are reviewed before switching to block (recorded in the progress log).
- **Account plan refuses a resource** (free plan, as with 7-day backups): stop, record, ask the
  human; never work around it.
- **Cost:** every new resource's monthly cost is shown before creation; R11 alerts at USD 24.
- **Live tests and rate limits:** one sign-in per role per run; a run is not repeated within 15
  minutes from one address.

## Non-functional
- **Availability (N9):** 99.9 % monthly target measured by R10; the uptime alarm pages the
  operator.
- **Recovery (N10):** RPO ≤ 1 h by PITR, RTO ≤ 4 h by the drill.
- **Observability (N12):** request ids in SSR logs; job backlog, errors, 5xx, database health
  alarms.
- **Accessibility (N13):** axe on the live suite; keyboard and 320 px in the review.
- **Portability (N14):** the organisation export and closure documented in the README.
- **Least privilege:** every new role has one purpose and the narrowest resource ARNs.
- **Config:** new keys `DEMO_RETIRED_KEEP_DAYS` (7, 1–90) in `env.ts`; `E2E_BASE_URL` is a test
  variable (documented in "How to test", not app configuration).

## Interpretations (open questions resolved here)
| Question | Decision | Based on |
|---|---|---|
| "Demo reset by a scheduled job" with append-only tables | Rotation: retire the old demo organisation, seed a new one, purge retired ones after a few days | ADR-017; invariants 2, 3, 6; ADR-024 purge |
| What "full E2E against the live URL" may do | Journeys and refusals as demo roles only, writes only in the demo, no sign-up | Live data must not be polluted; rate limits per address |
| "Measured externally" uptime | Route 53 health check on `/api/ready` with an alarm | N9, A2 |

**Register** (doc 01 §1.6, ticket 04 writes them): A170 nightly demo reset by rotation and the
purge of retired demo organisations; A171 the live end-to-end suite rules.

## Decisions taken (coordinator to confirm)
| # | Decision | Default taken | Reason |
|---|---|---|---|
| D1 | How resources are made | New resources as one AWS CDK (TypeScript) app in `infra/` with its own `package.json` (outside the app's build, lint and lockfile), two stacks: `HostelOps` (ap-south-1: R1–R6, `hostel-alerts`, R9 but the uptime alarm, R11) and `HostelEdge` (us-east-1: R7, R10, `hostel-alerts-edge`, the uptime alarm); `cdk diff` is what the human approves | ADR-015 names CDK; reviewable and repeatable; keeps CDK out of the app bundle |
| D2 | Stage 0 resources | Stay CLI-made, referenced by name; changes C1–C5 as reviewed CLI commands written into the README; TD18 narrowed to "Stage 0 resources not in code" | Importing stateful RDS/S3 into CloudFormation risks replacement for no user value |
| D3 | `cdk bootstrap` | Allowed in both regions (its toolkit bucket and roles), shown to the human with the rest | Required by CDK deploy |
| D4 | Demo reset mechanism | Rotation through `POST /api/demo/reset` on the job runner's secret and Lambda | One secret, one Lambda; a job handler can't open its own `withTenant` |
| D5 | Purge of retired demo organisations | After `DEMO_RETIRED_KEEP_DAYS` (7) by the reset itself; A104's exception covers only the live demo | Keeps the runner's organisation walk short (TD82) |
| D6 | WAF common rule set | Count for 7 days, then block | Avoid locking out real requests before seeing samples |
| D7 | Mail sender | Keep the verified email-address identity; a domain with DKIM/DMARC is TD170 | No domain is owned; deliverability risk accepted for the demo |
| D8 | Lambda runtime | The newest Node.js LTS runtime Lambda offers at creation, no npm dependencies | Nothing to patch but the runtime |
| D9 | Live E2E location | `e2e/live/` with `pnpm test:e2e:live`, run by the coordinator (not CI, which has no live access) | CI stays hermetic |
| D10 | Release tag | `v1.0.0` on `main` by the coordinator after the human's go | Commits and tags only when asked |
| — | Proposed ADR | **ADR-030 (proposed): Operations infrastructure** — new AWS resources in a separate CDK app (`infra/`), Stage 0 resources referenced, demo reset by rotation through the runner's Lambda | Records D1, D2, D4 for reviewers (doc 10 §10.8.2 "Infrastructure as code") |

## Decisions
- ADR-030 (proposed) above; the coordinator numbers it and writes it in doc 08 when approved.
- **Dependencies:** `aws-cdk-lib`, `constructs` and the `aws-cdk` CLI, in `infra/package.json`
  only (ADR-015 names CDK; explain the install to the human first). No app dependency.
- **Debt closed:** KD80, TD6, TD15, TD16, TD17, TD19 (or re-dated), TD23, TD100's bucket rule;
  **narrowed:** TD18; **new:** TD170 (mail domain), TD171 (retired demo organisations' audit
  rows remain until purge).
