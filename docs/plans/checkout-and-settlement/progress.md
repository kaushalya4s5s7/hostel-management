# Progress: checkout-and-settlement

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | 01 | Notices (F10.1, AC1–AC4): `checkout.view` read permission (permissions.ts, doc 03 §3.5, read-only test); tables `notices` (migrations 0066 generated, 0067 custom: stay FK, forced RLS, no delete, immutability trigger `notices_immutable`); `src/server/settlement/` (`submitNotice`, `withdrawNotice`, `listNotices`, `checkoutTiles`, `noticeForStay`, `residentCheckout`, `ownNotice`, export entry KD120); transfer guard (D16); `/o/[orgSlug]/checkout` (nav "Checkout"), Checkout panel on the resident page, `/portal/checkout` (nav "Moving out"); errors `NOTICE_EXISTS`; audit `notice.submitted`/`notice.withdrawn`; isolation and audit sweeps extended. Decisions: a retry is matched on (org, key) and the submitter; the portal action takes no `stayId`; the resident's `notice` status is set in the same transaction. Gotchas: the settlement cancel on withdrawal and the "submitted settlement refuses withdrawal" rule are marked in `withdrawNotice` for ticket 03; the org-data seed resets the seeded resident to `prospect` after its notice (purge tests read it as is); the Checkout list links to the resident page until ticket 02 adds `/checkout/[stayId]`. |
