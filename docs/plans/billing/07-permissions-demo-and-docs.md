---
type: ticket
id: billing-07
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: [billing-06]
acs: [AC22, AC23, AC24, AC25]
---

# 07 Permission matrix, scope, read-only, isolation sweep, demo billing, docs

## Steps
- **Reads and scope** (AC22):
  - `tests/db/billing-reads.test.ts`: list filters and a bad filter (`VALIDATION_FAILED`), 20
    per page with a stable order;
  - an accountant scoped to P1 gets `NOT_FOUND` on P2's invoice, run, template and stay charge;
  - warden and maintenance get 403 from every `/billing` page (`forbidden()`, ADR-022) and no
    nav section;
  - the resident-page panel shows edit controls by permission.
- **Permissions** (AC23): `tests/db/billing-permissions.test.ts`, every role × every billing
  action:
  - owner, admin and accountant allowed for configure/run/invoice;
  - owner and accountant for adjust/void/approve/reject; admin `FORBIDDEN`;
  - warden and maintenance `FORBIDDEN`; resident `FORBIDDEN`/`NOT_FOUND`;
  - nothing written on any refusal.
- **Read-only** (AC23): append every billing write to `tests/db/read-only.test.ts`
  (`ORG_READ_ONLY`, nothing changes; reads and the PDF still work), plus a running run that
  stops `failed` with `ORG_READ_ONLY` and resumes after renewal.
- **Isolation and audit** (AC24):
  - check `SERVER_ACTIONS` and `AUDIT_CASES` are complete for tickets 01–06, and each audit
    row is complete (actor or system, role, entity, property, reason where required);
  - check every new table is in the RLS catalogue check.
- **Demo** (AC25): `seedDemoBilling` in `src/server/billing/demo.ts`, called from
  `scripts/seed-demo.ts` after `seedDemoStays`:
  - on DEMO-1, through the real engine with a fake clock, last month's and this month's runs;
  - one template charge;
  - one manual adjustment below the threshold, one pending correction above it, one late fee
    on last month's invoice, and a transfer credit (the demo resident's transfer);
  - idempotent: the second seed issues nothing (the engine's keys), and corrections are found
    by a fixed idempotency key;
  - demo audit rows keep a null actor where `demo.test.ts` requires it. Check that test's rule
    and use the system actor;
  - `tests/db/demo-billing.test.ts`.
- **Docs:**
  - `ARCHITECTURE.md` rows: `src/server/jobs`, `src/server/ledger`, `src/server/billing`,
    `src/lib/billing`, the billing pages, actions and the PDF route, `/api/jobs/run`,
    `scripts/run-jobs.ts`; "Where do I change…" rows for a new job type and a new invoice
    line kind;
  - `README.md`: features, the demo section, the config table (the six new keys);
  - doc 03: billing rows and codes as the spec's deltas, the `/api/jobs/run` 404 when
    unconfigured, the new PDF route;
  - doc 04:
    - §4.2.5 (cycle key with `property_id`, kind `adjustment` with `adjusts_invoice_id` and
      `adjustment_reason`, `billing_settings`, `invoice_corrections`, the late fee on its own
      adjustment);
    - §4.2.9 and §4.3 (`jobs` is a tenant table);
    - §4.5 (the cycle run and the late fee as implemented);
  - doc 01 §1.6: A80–A89 as listed in the spec;
  - doc 09 §9.5: rows for `JOB_KICK_SECONDS`, `JOB_MAX_ATTEMPTS`, and
    `JOB_RUNNER_SECRET` "required in production";
  - GLOSSARY: invoice kinds gain `adjustment`; add *Coverage*, *Amount due*, *Correction*,
    *Cycle start month*;
  - `docs/tech-debt.md`:
    - TD80: runs start by hand each month;
    - TD81: no property-wide charge;
    - TD82: the runner walks every organisation, trigger > 500 organisations;
    - KD80: the Scheduler and Lambda are provisioned by hand until release's CDK;
    - KD81: no invoice notification until communications part 2.

## Notes
- **Shared files touched:** `tests/db/read-only.test.ts`,
  `tests/db/isolation-and-audit.test.ts`, `scripts/seed-demo.ts` (one call), `ARCHITECTURE.md`,
  `README.md`, `GLOSSARY.md`, `docs/design/01-requirements.md`, `03-api-contract.md`,
  `04-high-level-design.md`, `docs/roadmap/09-implementation-plan.md`, `docs/tech-debt.md`.
- **Not touched:** `permissions.ts` (no new permission), `.env.example` (the coordinator).
- The final report lists the six env keys for `.env.example`, and the infrastructure step:
  - EventBridge Scheduler every 5 minutes → a Lambda (55 s) that POSTs to `/api/jobs/run` with
    the secret from Secrets Manager;
  - `s3:PutObject` for the compute role.
