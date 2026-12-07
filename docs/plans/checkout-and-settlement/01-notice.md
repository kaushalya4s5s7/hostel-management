---
type: ticket
id: checkout-and-settlement-01
feature: checkout-and-settlement
status: ready-for-agent
spec: docs/specs/checkout-and-settlement.md
depends_on: []
acs: [AC1, AC2, AC3, AC4]
---

# 01 Give notice and see the computed exit date (F10.1, F10.3; tracer)

The thinnest checkout path end to end: a resident gives notice in the portal, the notice is
stored with its immutable original and computed exit date, and staff see it in the new
Checkout section and on the resident page. Staff can record a notice on the resident's behalf,
and either side can withdraw.

## Steps
- **Permission** `checkout.view` (D2, A120):
  - `src/server/identity/permissions.ts`: append to `PERMISSIONS`, `PERMISSION_MATRIX`
    (`row(A, A, A, A, N, O)`), `PERMISSION_KIND` (`read`) and `SUPPORT_VIEW_PERMISSIONS`;
  - doc 03 §3.5: add the row in the same commit (`authorize.test.ts` parses the doc);
    `permissions.test.ts` pins the list.
- **Schema** (migrations in the slot the coordinator reserves; one generated `notices`, one
  custom `checkout_notices_constraints`):
  - `notices(id, org_id, property_id, stay_id, resident_id, submitted_at, submitted_by,
    submitted_role, intended_exit_date?, computed_exit_date, reason?, original jsonb, status
    active|withdrawn|completed, withdrawn_at?, withdrawn_by?, withdrawal_reason?,
    completed_at?, idempotency_key, created_at)` with composite FKs to stay/resident/property
    like `stays`;
  - `UNIQUE(org_id, idempotency_key)`; `UNIQUE(stay_id) WHERE status = 'active'`; index
    `(org_id, property_id, status, computed_exit_date)`;
  - trigger: UPDATE may change only `status` (active → withdrawn | completed), the withdrawal
    fields and `completed_at`; no DELETE (AC3);
  - RLS enabled and forced (copy the pinned `tenant_isolation` policy); add the table to
    `tests/db/migrations.test.ts`.
- **Service** `src/server/settlement/notices.ts` (new module, D1):
  - `submitNotice` ✱ and `withdrawNotice` with the rules and codes of the spec;
    `computed_exit_date` from `propertyDate(clock.now(), tz)` + `notice_days`;
  - resident status `notice` / back to `active`; audit `notice.submitted` / `notice.withdrawn`;
  - reads: `listNotices` (filters property, status, resident search; `PAGE_SIZE`),
    `noticeForStay`, `ownNotice` (portal).
- **Transfer guard** (D16): `src/server/allocation/transfer.ts` refuses a stay with an active
  notice (`INVALID_TRANSITION`); one test in `tests/db/allocation-transfer.test.ts`.
- **Export** `src/server/settlement/export.ts` with the `notices` entry (idempotency key
  omitted with a reason; purge `retain`, D19) and one line in `src/server/export/registry.ts`.
- **UI:**
  - `/o/[orgSlug]/checkout` (nav section "Checkout", `checkout.view`; append to
    `src/components/shell/nav-items.ts`): tile "Active notices", the Notices tab, empty state;
  - the resident page "Checkout" panel (status, computed exit date, "Record notice" with a
    required reason, "Withdraw");
  - `/portal/checkout` (portal nav "Moving out"): the policy, "Give notice", "Withdraw".
- **Errors** (append): `NOTICE_EXISTS` (409). **Audit** (append): `notice.submitted`,
  `notice.withdrawn`.
- **Tests:** `tests/db/checkout-notices.test.ts` (AC1 with the fake clock at the IST day
  boundary, AC2, AC3 as `app_rw` bypassing services, AC4 except the settlement cancel, which
  ticket 03 adds).

## Notes
- **Shared files:** `permissions.ts`, doc 03 §3.5, `schema.ts`, `drizzle/`, `errors.ts`,
  `audit/actions.ts`, `export/registry.ts`, `nav-items.ts` (+ portal nav),
  `allocation/transfer.ts`, `migrations.test.ts`. Append only, in a block marked with the
  track's comment.
- Lock order: resident, then stay, then notice.
- The resident's portal context has an empty property scope: use ownership
  (`residentUserId`) for `authorize`, as maintenance's portal does.
