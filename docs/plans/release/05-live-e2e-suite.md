---
type: ticket
id: release-05
feature: release
status: ready-for-agent
spec: docs/specs/release.md
depends_on: [release-03, release-04]
acs: [AC8, AC11]
---

# 05 The end-to-end suite against the live URL

**Runs only after features 6, 7, 9, 10 and 12 are merged and deployed:** it drives their
journeys live.

## Steps
- `playwright.config.ts`: when `E2E_BASE_URL` is set, no `webServer`, no `globalSetup`, base URL
  from it, project `live` with `testDir: e2e/live`; otherwise unchanged. `pnpm test:e2e:live`.
- `e2e/live/auth.setup.ts`: one demo sign-in per role, saved storage states (at most 6 sign-ins).
- Specs per feature journey and refusal (spec "Live end-to-end suite"), axe at 320 px and
  1280 px on one page per section; writes only in the demo organisation; never sign-up, invite a
  real address, or call the reset or runner routes.
- AC8: the six buttons, the banner, and the morning-after-reset check (data as seeded).
- Run against the live URL; 0 failures, 0 retries; check afterwards that the run's audit rows all
  belong to the demo organisation (read-only query as the coordinator); record in progress.md.

## Notes
- The existing local suite keeps working unchanged (`pnpm test:e2e`).
- A failing journey is a bug in its feature: fix it there (with a test) or register it, and
  re-run; never loosen the live spec.
