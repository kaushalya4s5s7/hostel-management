---
type: ticket
id: identity-and-access-01
feature: identity-and-access
status: resolved
spec: docs/specs/identity-and-access.md
depends_on: []
acs: [AC17]
---

# 01 Mailer interface, captured mail and /dev/mailbox

## Steps
- Env: `MAIL_BACKEND` (`capture` | `ses`, default `capture`; production requires `ses`),
  `MAIL_FROM` (required when `ses`). Update `.env.example`, README config table, doc 09 §9.5.
- `src/server/mail/`: `Mailer` interface (`send({to, subject, text, html?, kind, orgId?})`);
  `capture` backend stores messages in a global `captured_mail` table (migration; no tenant
  policy; under `MAIL_BACKEND=ses` only demo-organisation mail, which is always
  captured, is written there); `ses` backend calls SESv2 `SendEmail` from
  `MAIL_FROM` (unit-tested with a mocked client). Templates for verification code, reset code,
  staff invitation (plain text + simple HTML).
- `/dev/mailbox` page lists captured mail newest first (to, subject, body, time); returns 404 when
  `APP_ENV=production` (AC17), tested over HTTP.
- A demo-organisation message is always captured, never sent via SES (flag passed by caller).
- Logger: mail send failure logs `mail.send_failed` with no address, code or token.

## Notes
- New dependency `@aws-sdk/client-sesv2` (SES is already in ADR-015; no new ADR).
- SES credentials at runtime come from the Amplify compute role (ticket for deploy wiring is
  part of the release feature; here unit tests only).
