# Tech debt and next steps

The handoff file. An agent or developer starting fresh reads this after `AGENTS.md` to know
what is unfinished, what is deliberately deferred, and what would trigger doing it. Close an
item by removing it here and noting the commit in the feature's progress.md.

## Pick up here (in order)

1. **Feature 0 `foundation`, Phase 4:** build the next ticket (`python3 scripts/plan.py next
   docs/plans/foundation`), one per context with `/slice`.
2. After the last ticket: `spec-reviewer` and `evaluator`, then the retro.
3. Ticket `foundation-11`: RDS, secrets and the Amplify service role exist (README "Deploy");
   the Amplify app needs the GitHub connection (console), then `scripts/smoke.sh <url>`.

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
| TD40 | The platform support list and the console's organisation list read each organisation under its own `withTenant`, one after another (the list is linear in organisations) | Fine for tens of organisations; slow past a few hundred | The list takes more than 1 s, or more than ~200 organisations | `src/server/support/cases.ts` (`listPlatformCases`), `src/server/platform/console.ts` (`listOrganisations`) |
| TD9 | Live payments | Simulated + Razorpay test mode only; live keys refused at boot | Merchant KYC done | ADR-009 (per-org credentials or Razorpay Route) |
| TD10 | WhatsApp/SMS channels | In-app + email only | Business account and template approval | doc 01 §1.4 (channel interface) |
| TD11 | No distributed tracing | Logs carry the request id; no X-Ray | Stage 1 | doc 10 §10.8.2 |
| TD18 | Stage 0 AWS resources created with the AWS CLI (README "Deploy"), not CDK | Not reproducible from code; drift possible | Feature `release` (CDK stack per doc 10 §10.8.2), or a second environment | README "Deploy", doc 10 §10.8.2 |
| TD19 | RDS backup retention 1 day, not 7 (ADR-002): the account is on the AWS free plan, which refuses more | Point-in-time recovery covers only the last day | Account plan upgraded; before real tenant data | `aws rds modify-db-instance --db-instance-identifier hostel-db --backup-retention-period 7` |
| TD22 | Invitation tokens appear in request paths (`/invite/<token>`, and `/sign-in?next=/invite/<token>`), so CloudFront/Amplify access logs would record them once enabled (the pages themselves send no referrer and are `noindex` since identity-and-access-12) | Low: access logs are off today; a token is single-use and expires in 7 days | When access logs are enabled (feature `release`): strip or hash the path's token in the logging config | `amplify.yml`, CloudFront log settings |
| TD17 | Amplify SSR logs do not reach CloudWatch (no `/aws/amplify/<app>` log group after deploys) | Failures are diagnosed by reproducing a production build locally and by `scripts/smoke.sh` | Feature `release`, or the first production incident needing server logs | retro R18 |
| TD15 | Failed-auth alarm and Performance Insights not yet set up (doc 10 §10.8.1 controls) | Connection logs reach CloudWatch, but nothing alerts | Feature `release` (alarms), before public launch | doc 10 §10.8.1 |
| TD23 | The demo organisation is restored only by `pnpm db:seed-demo` (run by every Amplify build with `DEMO_MODE=true`), not by ADR-017's scheduled reset job; between deploys a visitor as demo owner/admin can revoke or re-role another demo account (its "Try the demo as …" button then answers "isn't available right now") or invite people | One demo role can be unusable until the next deploy or a manual seed; credentials, two-step sign-in and other visitors' sessions are protected (ADR-021, identity-and-access-10) | Feature `demo` (reset job, with TD16's purge), or the first report of a broken demo role | `src/server/identity/demo.ts` (`seedDemo`), `amplify.yml` |
| TD24 | Invitations ignore property scope: `inviteStaff` always grants all properties and `acceptInvitation` copies none (doc 03 lists `propertyIds[]`); the scope is set afterwards on the Staff page (`setMemberProperties`, properties-and-inventory-01) | A new warden starts with every property until an owner narrows it; the invitation's `property_ids` column stays unused | Feature `residents` or any feature touching invitations: take the choice at invite time, validate ids against `properties`, copy to `membership_properties` on accept | `src/server/identity/invitations.ts`, `src/server/identity/members.ts` |
| TD16 | In production, demo-organisation mail is written to `captured_mail` (`demo: true` is always captured, ADR-021): plain-text codes and invitation links, no reader (the mailbox is 404) and no retention | Rows grow and keep demo tokens readable to anyone with database access | Feature `demo` (reset job): purge `captured_mail` in the same job that resets the demo organisation; sooner if the table passes 10,000 rows | `src/server/mail/index.ts`, ADR-021 |
| TD12 | Read replica, audit/ledger partitioning, summary tables | Live aggregates on the primary | Report load affects interactive p95; `audit_log` > 50 M rows | doc 10 §10.5 |
| TD13 | Field-level encryption for sensitive data | No health/safeguarding data in Phase 1 | Phase 2 safeguarding features | doc 06 §6.6 |
| TD14 | Formal DPDP review | No compliance claim is made | Before onboarding real tenants (PRD §13: counsel required) | doc 06 §6.6 |
| TD50 | The landing footer's Legal column links to the page sections (promise, pricing notes): no privacy policy or terms pages exist | No standalone legal text for a visitor | Before onboarding real tenants (with TD14, counsel review) | `src/components/landing/site-footer.tsx` |
| TD51 | `next/image` writes `style="color:transparent"` on every image, which is allowed only by the CSP's `style-src-attr 'unsafe-inline'` (as for Next's own error pages) | Four inline style attributes on `/` | If the CSP drops `style-src-attr`: swap the landing images for plain `<img srcset>` through the image optimiser | `src/lib/security-headers.ts`, `src/components/landing/` |
| TD52 | Landing photos are Unsplash stock (a dorm in Puducherry, a PG room, two portraits), not our own customers | The pictures illustrate, they are not testimonials | When a real customer allows their own photos | `docs/design/landing-credits.md` |
| TD53 | The Free/Starter/Professional/Business prices on the landing page are PRD §12 hypotheses, hard-coded and labelled indicative | Copy can drift from the plans the product enforces | When subscriptions-and-support publishes its plan table: read the landing plans from it | `src/components/landing/sections.tsx` |
| TD60 | An expired hold keeps `status = 'active'` until the next write on its bed marks it `expired` (lazy expiry, ADR-007); no job tidies them | None for readers (the board, counts, refusals and history all treat `hold_expires_at <= now` as vacant or expired); a raw SQL report on `stays.status` would count a stale hold as active | The job runner (feature 5): a daily job marking expired holds, or the first report that reads `stays.status` directly | `src/server/allocation/common.ts` (`expireStaleHolds`), `src/server/inventory/stays.ts` |
| TD61 | Out of scope of allocation: a rate change without a change of bed, and a transfer dated in the future (reserve the target with a hold and transfer on the day) | Billing starts from the stay's rate snapshot; a different rate comes only with a transfer | Feature 5 (billing adjustments), or the first operator who needs a dated rate change | `src/server/allocation/transfer.ts` |

## Known debt (to fix)

| ID | Debt | Impact today | Fix in | Where |
|---|---|---|---|---|
| KD4 | `TRUSTED_PROXY_HOPS` defaults to 0 (the last `x-forwarded-for` entry is the client); the real hop count behind Amplify's CloudFront has not been observed yet | If Amplify appends a hop after CloudFront, every client shares the CloudFront edge address: per-IP limits (sign-in per IP, sign-up per IP, code endpoints) become per edge, so busy edges hit them sooner (fails closed, never spoofable) | Before the identity feature is deployed: log `x-forwarded-for` once on the live app (or read Amplify docs), set `TRUSTED_PROXY_HOPS` in `amplify.yml` | `src/lib/client-ip.ts`, `src/proxy.ts` |
| KD7 | `mfa.enabled`/`mfa.disabled` audit rows are written by the auth `after` hook right after Better Auth commits the change (the library owns `two_factor`/`user` writes and their transaction), one `withTenant` per organisation (likewise `session.ended` rows after the first organisation's, which shares the session delete's transaction: identity-and-access-11): a crash in between loses the rows (invariant 6 asks for the same transaction) | A rare missing audit row for an MFA change; the change itself is never unaudited-and-undone the other way round; a failure logs `audit.write_failed` | When the outbox exists (feature 2+), or if the library exposes a transaction hook | `src/server/identity/mfa.ts` (`recordMfaChange`), `auth.ts` |
| KD8 | No recovery for a lost authenticator: backup codes are issued once (no regeneration, `/two-factor/generate-backup-codes` is off) and nobody can reset another user's TOTP | An owner/admin who loses the phone and all 10 codes can't sign in; a warden can still turn it off only while signed in | identity-and-access-08 (member management) or the platform support role: an audited TOTP reset that ends the user's sessions | `src/server/identity/auth.ts` (`DISABLED_PATHS`) |
