---
type: ticket
id: app-redesign-02
feature: app-redesign
status: ready-for-agent
spec: docs/specs/app-redesign.md
depends_on: [app-redesign-01]
acs: [AC3, AC7]
---

# 02 Auth layout, auth pages and the organisation picker

## Steps
- **Bed-grid motif:** `src/components/brand/bed-grid.tsx` (server component, SVG or CSS grid,
  `aria-hidden`, props for columns/rows/tinted cells, deterministic pattern) and
  `src/components/brand/wordmark.tsx` (a small 3×3 bed-grid mark + "Hostel Management" in
  Bricolage). Optional `animated` prop: cells fade in staggered via CSS classes (no inline
  styles; use nth-child delays), off under reduced motion.
- **Auth layout (`src/app/(auth)/layout.tsx`):** the spec's two-column layout; the photo panel
  (`public/landing/hero-room.webp` or `dorm.webp`, `next/image fill sizes="50vw"`, decorative
  alt) with a teal veil, the bed grid and one line of copy, shown only `lg:`. Theme switch in a
  small footer line. Keep `main#main-content`.
- **Pages:** sign-in, sign-up, verify-email, forgot-password, reset-password, invite/[token],
  account/security (+ setup): heading + one-line subtitle, forms with the new primitives,
  alerts as rounded tinted strips (destructive / status) keeping `role` and focus behaviour.
  Demo sign-in becomes role tiles. Do not change any form logic, labels used by tests, routes
  or server actions; check `e2e/` and component tests for text/labels they select by and keep
  them.
- **`/orgs`:** wordmark header, choices as 20 px panels with an initial avatar.
- **Check:** `scripts/verify.sh --quick`; run the component tests under `src/components/auth`
  and `src/app` that exist.
