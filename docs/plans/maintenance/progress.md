# Progress: maintenance

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | maintenance-01 | `tickets` and `ticket_events` (migrations 0030 tables, 0031 RLS + append-only trigger + column-level INSERT; a ticket can't be deleted by `app_rw`); `ticket.view` / `task.view` in the matrix and doc 03 §3.5; `src/server/maintenance` (`createTicket` for triage roles, `listTickets`, `getTicket`, `loadTicket`); queue, new and detail pages; Maintenance nav section. Decisions: `ticket_events` is inserted with raw SQL (the column-level grant excludes `id`/`created_at`, which the ORM would name); a bed has a single-column FK (beds has no `(id, property_id)` key and ticket 01 doesn't edit another feature's table), the service checks bed to room; both env keys (`TICKET_MAX_PHOTOS`, `TICKET_REOPEN_DAYS`) are added here because `common.ts` reads them. `isolation-and-audit.test.ts` stays red on its two scan tests (new server action, new audit action) until ticket 05 adds the sweep entries; `.env.example` is the coordinator's. |
