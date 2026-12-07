---
type: ticket
id: subscriptions-part-2-03
feature: subscriptions-part-2
status: ready-for-agent
spec: docs/specs/subscriptions-part-2.md
depends_on: [subscriptions-part-2-02]
acs: [AC5, AC6, AC7, AC9]
---

# 03 Account closure, the closed organisation, and reopening (F17.2)

## Steps
- **Schema:** add `closed_at`, `closed_by`, `purge_after` and `status_before_closure` to
  `subscriptions`, with a check that `closed` ⇔ `closed_at`/`purge_after` not null.
  Migration `0047_subscriptions_closure.sql` (generated). Register the new columns in
  `src/server/subscriptions/export.ts` (the catalogue test fails until you do).
- **Permission:** `org.close` (owner `all`, `read` kind, with the comment from the spec), and
  its doc 03 §3.5 row.
- **Env:** `CLOSURE_RETENTION_DAYS` (30, 7–365) and its `env.test.ts` default.
- **Service** (`src/server/subscriptions/closure.ts`):
  - `requestClosure(ctx, { confirmSlug, reason })` and `reopenOrganisation(ctx)`. Each locks
    the subscription `FOR UPDATE` first (R47: one lock, then the work), and audits `org.closed`
    or `org.reopened`.
  - Closure revokes active support grants and pending invitations in the same transaction,
    reusing the update shapes of `src/server/support/access.ts` and
    `src/server/identity/invitations.ts` (without their per-item audit rows: the counts go in
    `org.closed`).
  - The demo organisation → `FORBIDDEN`.
- **Ctx** (`src/server/identity/ctx.ts`):
  - add the closure columns to `SUBSCRIPTION_COLUMNS`;
  - in a closed organisation, `resolveCtx` keeps only owner memberships (none → NOT_FOUND),
    and `resolveSupportCtx` returns null;
  - `Ctx` gains `closedAt` and `purgeAfter`;
  - the portal context keeps working;
  - `authorize()` uses a closed-specific `ORG_READ_ONLY` message.
  - Extend `tests/db/context.test.ts` and `src/server/identity/read-only.test.ts`.
- **Platform:** `changePlan` → `INVALID_TRANSITION` when closed (`src/server/platform/
  console.ts`); the console list shows closed and the purge date.
- **UI:**
  - the closure panel and dialog, and the reopen button, on `/o/[orgSlug]/account`;
  - `ClosedNotice` (`src/components/subscriptions/`) in the management layout for owners and
    in the portal layout;
  - `/orgs` shows a closed organisation without a link for non-owners (the subscription
    status is already readable through the own-row policy);
  - actions `requestClosureAction` and `reopenOrganisationAction` in `account/actions.ts`.
- **Tests:**
  - `tests/db/closure.test.ts`: AC5; AC6 (one session per role, the document route, the
    portal, the platform actions; reuse the write list of `tests/db/read-only.test.ts` for the
    owner); AC7 (fake clock at `purge_after` − 1 s and at `purge_after`);
  - sweep and audit entries in `tests/db/isolation-and-audit.test.ts`.

## Notes
- Sessions are not ended (a user may belong to other organisations): access is decided per
  request.
- Revoked grants and invitations are not restored by reopening; the notice text says so.
- Shared files: ctx.ts, authorize.ts (message only), permissions.ts + doc 03, env.ts,
  platform/console.ts, the management and portal layouts, `/orgs` page, the sweep test.
