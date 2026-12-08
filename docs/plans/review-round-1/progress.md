# Progress: review-round-1

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-08 | review-round-1-01 | `PAYMENT_PROVIDER` refuses `simulated` in production unless `DEMO_MODE=true` (`src/server/env.ts`; six production fixtures in the environment tests now state they are the demo). Portal Home counts open, assigned, in progress and reopened complaints. `unusableFilters` (`src/lib/list-filters.ts`) and `<UnusableFilters>` on Maintenance, Tasks, Expenses, the open-tickets report and Billing (which used its own copy). The other reports already showed a notice for their number and date filters |
| 2026-12-08 | review-round-1-02 | `SettlementView.depositPaidPaise`: the deposit invoiced minus what is unpaid on the deposit invoices issued since the resident's previous approved settlement (`depositPaid` in `src/lib/settlement.ts`, the query in `src/server/settlement/view.ts`). The offset is a ledger entry and not an allocation, so the figure does not move at approval. Staff and portal pages say "Deposit invoiced" and "Deposit paid" and add a sentence when they differ. Formula unchanged (ADR-028) |
| 2026-12-08 | review-round-1-03 | `.github/workflows/jobs.yml` (ADR-030) and `resetDemo({ force })` behind `POST /api/demo/reset?force=1`; `e2e/live/global-teardown.ts` calls it when `JOB_RUNNER_SECRET` is in the environment. Gotcha: an unforced reset does nothing on a day the demo was already seeded, which includes the day of a deployment |
| 2026-12-08 | review-round-1-04 | `/privacy` and `/terms` (`src/components/legal/legal-page.tsx`), linked from the landing footer and sign-up; `e2e/policies.spec.ts`. `e2e/live/portal-accessibility.spec.ts`: ten portal pages at 375 and 768 px (axe, no sideways scroll) and the online payment by keyboard only; run on the live URL: 4 passed, nothing to fix |
| 2026-12-08 | review-round-1-05 | README: stay flow, status row, "How a settlement is calculated", "What changed after the first review", "What is deliberately not built", the scheduler, the tester path for sign-up. Backup retention 7 tried again: `FreeTierRestrictionError` (TD19 stays). Not done here: the SES production-access request and the restore drill wait for the human |
