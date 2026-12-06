---
type: ticket
id: identity-and-access-12
feature: identity-and-access
status: ready-for-agent
spec: docs/specs/identity-and-access.md
depends_on: [identity-and-access-11]
acs: [AC21, AC22]
---

# 12 Accessibility pass and the end-to-end journey

## Steps
- Playwright + axe on sign-up, sign-in, verify, forgot/reset, invitation, staff, security
  pages: light/dark, 320/1280 px, keyboard, inline field errors keep values, submit disabled
  while pending (one request per double click), focus to first error (AC21).
- Journey: owner signs up → verifies via `/dev/mailbox` → enrols TOTP (test computes the code
  from the shown key) → invites a warden → warden accepts and sees warden nav → owner revokes →
  warden's next navigation lands on `/sign-in` (AC22).

## Notes
- The e2e server runs with `MAIL_BACKEND=capture`, `DEMO_MODE=true`.
