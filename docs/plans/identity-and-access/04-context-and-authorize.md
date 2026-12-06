---
type: ticket
id: identity-and-access-04
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-02]
acs: [AC8, AC9]
---

# 04 getCtx() and authorize() with the full permission matrix

## Steps
- `src/server/identity/permissions.ts`: the doc 03 §3.5 matrix as data (roles × permissions,
  ● / ◐ / —), platform roles separate.
- `getCtx()` for pages, server actions and route handlers: session → user → org from the URL
  slug → active membership/role → property scope (`all` or ids). No session → redirect
  `/sign-in?next=` (pages, same-site only) or `UNAUTHENTICATED`; no active membership → 404
  identical to unknown slug (AC8). Unverified → `/verify-email`.
- `authorize(ctx, permission, resource?)`: matrix + property scope + ownership (resident ⇢ own
  record, maintenance ⇢ assigned); foreign/out-of-scope → `NOT_FOUND`, visible without
  permission → `FORBIDDEN` (AC9). Generated test: one case per role × permission cell.
- Active role: stored per session (or cookie bound to session) when a user has several roles.
- Post-sign-in landing: one org → `/o/<slug>`; several → `/orgs` picker; resident-only → `/portal`.

## Notes
- ≤ 2 indexed queries per `getCtx()`; cache per request with React `cache()`.
- dependency-cruiser: only `src/server/identity` exports getCtx/authorize to app code.
