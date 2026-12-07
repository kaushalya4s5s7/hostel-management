# Progress: communications

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

Reserved slots (PARALLEL.md standing rules): migrations 0039–0044, debt TD90–TD99 / KD90–KD99,
doc 01 §1.6 register A90–A99. Part 2 (scheduled dues reminders through the outbox) is specified
after `billing` merges.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | 01 | Publish and inbox built. Migrations `0039_communications_announcements` (generated, renamed) and `0040_communications_rls` (custom; snapshot copied from 0039, journal idx 39/40). Tables `announcements`, `announcement_properties`, `notifications`. Service `src/server/communications/` (`audience.ts`, `announcements.ts`, `inbox.ts`, `common.ts`); staff pages under `/o/[orgSlug]/announcements` and `/inbox`, portal `/portal/inbox`; unread count in both shells (`UnreadCount`). Decisions: `resident_count` counts residents who are not also staff, so `recipient_count = staff_count + resident_count` (a DB check); publishes in one organisation are serialised by `pg_advisory_xact_lock`, so the daily limit and the idempotency lookup are exact; `created_at` comes from the Clock (needed by AC4's fake-clock case). `previewAudience` returns `emails = total` until ticket 03 applies preferences. **Gotchas:** the `.env.example` test in `env.test.ts` fails for any new env key because builders may not edit `.env.example` (deny rule), and the pre-commit hook runs every staged test file, so `env.test.ts`'s defaults edit (two keys) is left unstaged and handed to the coordinator with `.env.example`. `migrations.test.ts`' table list is alphabetical, so its rows are inserted in order rather than appended. Raw `tx.execute` rows return timestamps as strings (tests and services convert). The two `isolation-and-audit` scan tests stay red until ticket 05. |

