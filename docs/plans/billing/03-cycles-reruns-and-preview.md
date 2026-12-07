---
type: ticket
id: billing-03
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: [billing-02]
acs: [AC7, AC9, AC10, AC11]
---

# 03 All four cycles, re-runs, chunks and the preview (F7.1, N2)

Makes the run safe to repeat and right for every cycle: quarterly, semester and annual stays,
the cycle start month setting, re-run passes, crash recovery, chunk progress and the preview
the operator confirms.

## Steps
- **Settings:**
  - `setBillingSettings` (`billing.configure`: propertyId, cycleStartMonth 1–12) upserts
    `billing_settings` and audits `billing_settings.updated` with before/after;
  - `/o/[orgSlug]/billing/settings` lists the properties in scope with their cycle start
    month, billing day, grace days and late fee (the last three read-only, linking to the
    property settings page). Charge templates join this page in ticket 04.
- **Engine:**
  - use the stay's cycle and the property's cycle start month for targets;
  - a quarterly, semester or annual stay is billed rate × 3/6/12 at its period start, a
    mid-period arrival to the end of its period, and it is skipped while covered.
- **Validation** of `startCycleRun` and `previewCycleRun`:
  - `periodStart` must be a billing day and ≤ the next period start (property's today);
  - an archived property → `INVALID_TRANSITION`.
- **Re-run:**
  - `startCycleRun` on a queued or running run returns it (`existing: true`, no new job);
  - on a completed or failed run it starts a new pass: `pass + 1`, cursor reset, status queued,
    a new job with dedup `cycle:<runId>:<pass>`, and audit `cycle_run.started` with the pass.
- **Failure:** a chunk that throws rolls back whole. The job retries and finishes from the
  cursor. After `max_attempts` the run is `failed` with `last_error`, and "Resume" (=
  `startCycleRun`) continues it.
- **Chunks:** `BILLING_CHUNK_SIZE` residents per transaction; the handler stops at the job's
  deadline. The run page shows the counts after each chunk (`aria-live="polite"`).
- **Preview:**
  - `previewCycleRun` runs the engine's pure computation in a read-only transaction and returns
    the residents to invoice, the deposit invoices and the total, plus the first `PAGE_SIZE`
    residents;
  - "Start run" opens it as a confirm step.
- **Env** (append): `BILLING_CHUNK_SIZE` (500, 1–2000).
- **Tests:**
  - `tests/db/billing-reruns.test.ts` (AC7): pass 2 after a new check-in; the same run while
    running; a handler made to throw after N residents (test hook through the registry), then
    retried; quarterly skipped Feb/Mar; the invariant helper after each;
  - `tests/db/billing-chunks.test.ts` (AC9): chunk size 2 with 5 residents; a kick budget
    smaller than the work, then `runJobs`;
  - `tests/db/billing-cycles.test.ts` (AC10, AC11): validation, preview = result, the preview
    writes nothing (row counts, audit, jobs), the quarterly 10 Feb example, settings change to
    July;
  - append `setBillingSettings` and `previewCycleRun` (read; list it if the sweep covers
    reads through actions) to `SERVER_ACTIONS`, and `billing_settings.updated` to
    `AUDIT_CASES`.

## Notes
- **Shared files:** `env.ts` (append), `audit/actions.ts`, `isolation-and-audit.test.ts`. No
  migration: `billing_settings` exists since 0033.
- The engine stays one pure computation with a thin DB layer, so preview and run can't drift:
  the preview calls the same function and discards the result.
