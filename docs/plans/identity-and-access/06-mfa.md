---
type: ticket
id: identity-and-access-06
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-03, identity-and-access-04]
acs: [AC6]
---

# 06 TOTP MFA: enrol, challenge, backup codes, enforcement

## Steps
- Better Auth two-factor plugin (TOTP + 10 backup codes). `/account/security/setup`: QR code
  (+ manual key), confirm with a code, show backup codes once.
- Enforcement in `getCtx()`: owner/admin (non-demo org) without TOTP → redirect to setup from
  every `/o/…` page; server actions return `MFA_REQUIRED` (AC6).
- Sign-in asks for TOTP or an unused backup code when enabled; a used backup code fails.
- `disableMfa` → `MFA_REQUIRED` for owner/admin in a non-demo org; allowed for others.
- Audit `mfa.enabled` / `mfa.disabled` (global user event: written to each active org of the
  user, or one platform-level row; decide and document).

## Notes
- QR rendering: `qrcode` (server-side SVG, nonce-safe; no inline style).
