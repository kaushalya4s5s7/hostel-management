# Progress: resident-portal

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | 01 | Access phases (ADR-029, appended to doc 08). `portalAccessOf` (`src/lib/portal-access.ts`), `resolvePortalCtx` reads the phase in one extra tenant query (`portalAccess`, `portalExitDate`, `portalAccessUntil`, `portalPropertyId` on `Ctx`); `authorize()` enforces ended/former after visibility; `requireSelf` (inbox/preferences) is `NOT_FOUND` when ended. `getPortalCtx({ allowEnded })`: default `notFound()` for ended, the layout and `/portal` pass `allowEnded`. Shell: `FormerBanner`, no nav when ended, `AccessEnded` page (property name and address until ticket 02 adds contacts). Refused actions hidden for former: New complaint, Reopen/Confirm, photo add, profile form, onboarding. `tests/db/context.test.ts` extended for the new ctx field and the second query. Gotchas: fake clocks in tests also drive the subscription, so test orgs must be set `active` with no period end; `startOnlinePayment` is asserted at `authorize(ctx, "payment.record")` until ticket 05. Routes are tested through their services (the route maps `NOT_FOUND` to one 404 body). |
