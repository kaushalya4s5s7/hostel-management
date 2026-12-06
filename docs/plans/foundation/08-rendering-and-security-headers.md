---
type: ticket
id: foundation-08
feature: foundation
status: ready-for-agent
spec: docs/specs/foundation.md
depends_on: [foundation-02]
acs: [AC14, AC15]
---

# 08 Rendering config and security headers

## Steps
- `next.config.ts`: Cache Components and partial prefetching off (ADR-019); a test reads the
  config. A test fails if any file under `src/` declares the Edge runtime (AC14).
- `proxy.ts` adds a per-request CSP nonce (`script-src 'nonce-…' 'strict-dynamic'`,
  `frame-ancestors 'none'`), `nosniff`, `Referrer-Policy`, `Permissions-Policy`; HSTS only when
  `APP_ENV=production` (AC15).

## Notes
- Read the Next.js CSP guide in `node_modules/next/dist/docs/` first: a nonce forces dynamic
  rendering, which matches ADR-019.
