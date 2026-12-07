---
type: ticket
id: subscriptions-part-2-04
feature: subscriptions-part-2
status: ready-for-agent
spec: docs/specs/subscriptions-part-2.md
depends_on: [subscriptions-part-2-03]
acs: [AC8, AC9]
---

# 04 Purge after the retention window, final sweep and docs (F17.2, N6)

## Steps
- **Schema:**
  - `subscriptions.purged_at`;
  - `documents.status` gains `purged` (its check constraint);
  - `org_exports.status` already has `purged`.
  - Migration `0048_subs2_purge.sql` (generated). If `app_rw` needs a new column grant, use a
    custom `0049_subs2_purge_grants.sql`; table-level grants only (R62).
- **Service** (`src/server/platform/purge.ts`): `purgeOrganisation(platformCtx, { orgId,
  confirmSlug }, deps)`.
  - `authorizePlatform(platform.manage)`, then the checks of the spec (closed,
    `now ≥ purge_after`, not demo, slug).
  - **Step 1:** list the storage keys of `documents` and `org_exports` inside `withTenant`,
    then `storage.deleteObjects` in batches of 1,000.
  - **Step 2:** one `withTenant` transaction, subscription locked first:
    - for every registry entry with `purge.kind = "anonymise"`, one UPDATE setting its
      replacements (built from the registry, so a later feature's table is purged by its
      entry alone);
    - documents and exports → `purged`;
    - memberships → revoked;
    - organisation name and slug replaced. `organizations` is global, so update it by id
      inside the same transaction;
    - `purged_at`;
    - one `org.purged` audit row with counts.
  - Retry-safe: step 1 ignores missing objects, step 2 is skipped if `purged_at` is set.
- **Action and UI:**
  - `purgeOrganisationAction` beside the other console actions
    (`src/app/platform/actions.ts`);
  - "Delete data" in the organisation dialog (`src/components/platform/`), shown when due,
    confirmed by typing the slug;
  - the list shows "Deleted on <date>".
- **Tests** (`tests/db/purge.test.ts`): AC8.
  - Seed canaries in every personal column of every registered table, plus files in local
    storage.
  - After purge: scan every tenant table's text and JSON columns (as admin) for the canaries.
    Only `retain` tables may still hold them.
  - Check: storage is empty for the organisation; the old slug can sign up again; there is a
    404 for each role; organisation B's rows are unchanged (a hash of its dump before and
    after); the retry after a thrown step 2 completes.
- **Sweep:** every new action and audit action is in `tests/db/isolation-and-audit.test.ts`
  (AC9); run the RLS catalogue, export catalogue and permission tests.
- **Docs, in this commit:**
  - ARCHITECTURE codemap rows (`src/server/export/`, `account/`, `/api/org-exports`, purge),
    and a "where do I change X" row: "A new tenant table → its RLS migration **and** its
    export registry entry (`src/server/<module>/export.ts`)";
  - README features and config rows; doc 09 §9.5 rows;
  - doc 03 rows: actions `requestOrgExport`, `requestClosure`, `reopenOrganisation`,
    `purgeOrganisation`, and the route `GET /api/org-exports/:exportId`;
  - doc 04 §4.2.9: `org_exports` and the subscription closure columns;
  - GLOSSARY: Organisation export, Closure, Retention window, Purge (_Avoid_: delete account,
    wipe);
  - doc 01 §1.6 rows A100–A105;
  - `docs/tech-debt.md` TD100–TD103 and KD100–KD101;
  - ADR draft `ADR-S1` and the ADR-016 amendment, in progress.md for the coordinator to
    number.

## Notes
- **Never bypass RLS:** the purge runs as `app_rw` inside `withTenant`, like the platform
  console.
- **Infra for the coordinator:** `s3:DeleteObject` and `s3:AbortMultipartUpload` on the
  documents bucket for `hostel-amplify-compute`.
