# Progress: identity-and-access

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-06 | — | Spec drafted (`docs/specs/identity-and-access.md`) and ADR-021 added after grilling; awaiting human approval |
| 2026-12-06 | — | Spec approved by the human; 12 tickets planned (01 mail → 12 accessibility + journey) |
| 2026-12-06 | identity-and-access-01 | `src/server/mail/`: `Mailer` (`send({to, subject, text, html?, kind, orgId?, demo?})`), `capture` backend → new global `captured_mail` table (migration 0006, no `org_id`/RLS), `ses` backend (`@aws-sdk/client-sesv2` 3.1185.0, `SendEmail` from `MAIL_FROM`, region ap-south-1 constant until `AWS_REGION` arrives in feature 3), templates `verificationCodeMail` / `resetCodeMail` / `staffInvitationMail`. `sendMail()` never throws: returns `false` and logs `mail.send_failed` (kind, orgId, error name only). `demo: true` always goes to capture, even under `ses` (so demo rows can land in `captured_mail` in production; the mailbox is 404 there). `/dev/mailbox` page lists newest 100; `notFound()` when `APP_ENV=production`. Env: `MAIL_BACKEND` (`capture` default, `ses` required in production), `MAIL_FROM` (required with `ses`). `amplify.yml` now writes `MAIL_BACKEND=ses` and `MAIL_FROM` from an Amplify env var: set `MAIL_FROM` in the Amplify console before the next deploy or the server refuses to start. Tests: env, templates, SES (fake client), delivery (log has no address/code/token), page (render + 404), `tests/db/mail.test.ts`, `e2e/mailbox.spec.ts` (200 with mail; a second `next start` with `APP_ENV=production` gives 404). Next tickets: read codes from `/dev/mailbox` in e2e by recipient (`article` filtered by address); pass `orgId` and `demo` when sending |
