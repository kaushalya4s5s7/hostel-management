---
type: spec
feature: review-round-1
status: approved
owner: human
approved_on: 2026-12-08
plan: docs/plans/review-round-1/
adrs: [ADR-009, ADR-010, ADR-017, ADR-023, ADR-028, ADR-030]
requirements: [F10.3, F12.1, F13.2, F15.1, N3, N9, N13]
---

# Spec: Review round 1

## Problem and why now
The reviewers of the Phase 1 release listed eleven faults on the live site and in the README
(2026-12-08). Most were registered as debt instead of fixed. This spec fixes what can be fixed
without paid AWS resources and states the rest with a plan. The human's instruction: "correct
all properly".

## Scope
- In: the provider guard, scheduled jobs without AWS, demo cleanliness, README accuracy, the
  settlement wording, the complaint count, the filter notices, privacy and terms pages, portal
  accessibility tests, the tester path for sign-up, and an honest statement of backups.
- Out (explicitly): closing the database port (needs a paid NAT gateway, TD1), malware scanning
  of uploads (paid, TD5), WhatsApp and SMS sent by the product (doc 01 §1.6, TD10), a changed
  settlement formula
  (ADR-028 stands).

## Behaviour (what, not how)
- **Provider guard.** With `APP_ENV=production` the simulated payment provider is accepted only
  when `DEMO_MODE=true`; otherwise the app refuses to start and names `PAYMENT_PROVIDER`.
- **Scheduled jobs.** A GitHub Actions schedule calls `POST /api/jobs/run` every 5 minutes and
  `POST /api/demo/reset` once a night, with the job secret held as a repository secret (ADR-030).
- **Demo cleanliness.** The live end-to-end suite ends by calling the demo reset when the job
  secret is in its environment, and says so when it is not.
- **Settlement wording.** The settlement shows the deposit invoiced and the deposit paid as two
  figures, and a sentence when part of the deposit was never paid. The formula is unchanged.
- **Complaint count.** Portal Home counts as open the complaints that are open, assigned, in
  progress or reopened; resolved and closed ones are not open.
- **Filter notices.** Maintenance, Tasks, Expenses and the open tickets report show the Billing
  notice when a URL filter was given with a value that is not in its list.
- **WhatsApp and SMS.** There is no provider. Staff get links that open WhatsApp or their
  messages app with the dues reminder written, and send it themselves.
- **Privacy and terms.** `/privacy` and `/terms` exist, are public and are linked from the
  landing page footer and the sign-up page.
- **Portal accessibility.** The portal pages pass axe at 375 px and 768 px, and the online
  payment can be made with the keyboard only.

## Acceptance criteria
- AC1: (provider guard, TD173) `parseEnv` with `APP_ENV=production`, `PAYMENT_PROVIDER` unset or
  `simulated` and `DEMO_MODE` unset or `false` throws naming `PAYMENT_PROVIDER`; the same with
  `DEMO_MODE=true` parses; with `razorpay` and its keys it parses whatever `DEMO_MODE` is;
  outside production nothing changes.
- AC2: (jobs by hand, TD172, TD23) `.github/workflows/jobs.yml` posts to `/api/jobs/run` or to
  `/api/demo/reset` when run by hand, reads the secret only from `secrets.JOB_RUNNER_SECRET`,
  fails the run on a non-200 answer and never prints the secret. A harness test reads the file
  and checks these. (Its 5-minute and nightly schedules were removed by AC13: GitHub never
  started them.)
- AC13: (the scheduler, ADR-032) `scripts/deploy-scheduler.sh` creates the Lambda
  `hostel-jobs-trigger`, the schedule `hostel-jobs-run` (`rate(5 minutes)` → `/api/jobs/run`,
  no retry) and `hostel-demo-reset` (`cron(30 21 * * ? *)` UTC → `/api/demo/reset`). The
  function's role reads one secret; the scheduler's role invokes one function, from this
  account only. The script holds no secret value and no account id.
- AC3: (demo cleanliness) `pnpm test:e2e:live` runs a teardown that posts to `/api/demo/reset`
  when `JOB_RUNNER_SECRET` is set and prints one line saying the demo was not reset when it is
  not. After a reset the demo holds only the seeded residents.
- AC4: (README) No sentence of the README says a Phase 1 part is still being built; it states
  that WhatsApp and SMS are not built, how a settlement is calculated when the deposit was
  invoiced but not paid, how jobs are scheduled, and how a tester signs up while SES is in
  sandbox. `tests/harness/readme.test.ts` checks the first two.
- AC5: (settlement wording, F10.3) For a resident whose 9,000 deposit invoice is unpaid, the
  settlement view returns deposit invoiced 9,000, deposit paid 0, dues offset 9,000 and
  refundable 0; after a 4,000 payment allocated to the deposit invoice, deposit paid is 4,000.
  The staff and portal pages label the figures "Deposit invoiced" and "Deposit paid".
- AC6: (complaint count, F15.1, TD181) With one open, one resolved and one closed complaint the
  portal home returns `open: 1`.
- AC7: (filter notices, TD177) `unusableFilters` returns the labels of the filters given with a
  value outside their list, in order, and nothing for an empty value; the four pages render the
  notice with a link that clears the filters.
- AC8: (privacy and terms) `GET /privacy` and `GET /terms` answer 200 signed out, each with one
  `h1`; the landing footer and the sign-up page link to both.
- AC9: (portal accessibility, TD140) At 375 px and 768 px the portal Home, Invoices, Payments,
  Complaints and Profile pages have no axe violation and no sideways scroll, and a resident pays
  an invoice online using only the keyboard.
- AC11: (WhatsApp and SMS without a provider, F13.2, TD10) On the resident page, a holder of
  `ledger.view` sees "Remind on WhatsApp" and "Remind by SMS" when the resident owes something:
  links (`wa.me`, `sms:`) that open the app with the dues message written. Nothing is sent or
  recorded by the product; a phone that is not E.164 gets no link.
- AC14: (the refund from payment records) `refundFromPayments` (deposit paid − deductions − dues
  other than the unpaid deposit invoice, never below 0) equals `settlementFigures(...).R` for
  every combination of paid and unpaid deposit, dues, credit and deductions the services accept.
  `SettlementView.paid` holds the deposit paid, the unpaid deposit cancelled and the dues offset
  that came out of the paid deposit; the staff and portal pages show these and never the
  ledger's raw offset.
- AC15: (approval closes the invoices it pays, ADR-033, TD182) `approveSettlement` writes the
  dues offset `O` as `payment_allocations` rows with `settlement_id` set and no `payment_id`: an
  unpaid deposit invoice first, then the resident's other open invoices oldest due first. A
  covered invoice ends `paid` with nothing due; the invoices' remaining dues add up to the
  settlement's `U`. The table refuses a row with no source or with two. The deposit paid on the
  settlement still counts payments only. Nothing is posted to the ledger beyond the settlement
  transaction, and a refused second approval adds no row.
- AC17: (no deposit invoice at exit) final billing of an ended stay issues the invoice for the
  days never billed and no deposit invoice, also when the stay never had one. Deposit invoices
  issued during a stay are unchanged.
- AC16: (operations without cost) `scripts/restrict-db-port.sh` allows port 5432 only from AWS's
  published EC2 ranges for `ap-south-1`, removes `0.0.0.0/0`, refuses to act on fewer than 10
  or more than 58 ranges, and opens the port again when the site stops answering ready.
  `scripts/deploy-scheduler.sh` creates the alarms `hostel-jobs-trigger-errors` and
  `hostel-jobs-trigger-silent` on the topic `hostel-alerts` and holds no address.
  `scripts/restore-drill.sh` deletes its copy and its address rule on exit, whatever happened.
- AC12: (Razorpay test mode on the deployed app, ADR-031) The Amplify build writes
  `PAYMENT_PROVIDER` from the Amplify variable of that name (default `simulated`); when it is
  `razorpay` it reads the two test keys from Parameter Store before the demo seed. No key is in
  the repository. The live keyboard-payment check accepts Razorpay's hosted checkout as the
  hand-off.
- AC10: (operations) Raising the database's backup retention to 7 days is tried; the result, the
  open port, the missing malware scan and the restore drill are stated in the README, each with
  what protects the data today and its plan.

## Edge cases and failure modes
- The jobs workflow runs while a deploy is in progress: a non-200 answer fails that run; the next
  run retries. GitHub may delay a schedule by several minutes; jobs are idempotent (ADR-023).
- A reset the same day does nothing (`retiredOrgId: null`), so the teardown is safe to repeat.
- A deposit collected by an import's opening payment counts as paid (it is an allocation).

## Decisions
- D1: the settlement formula stays (ADR-028). An unpaid deposit invoice is in dues, so the offset
  cancels it; only the wording misled.
- D2: scheduled jobs move from EventBridge Scheduler to a GitHub Actions schedule while the
  account has no credits (ADR-030).
