# Progress: residents

Handoff log, newest last. One entry per ticket: date, ticket id, what changed, decisions,
gotchas for the next session.

| Date | Ticket | Entry |
|---|---|---|
| 2026-12-07 | — | Spec drafted from PRD FR-04 (doc 01 F4.1–F4.4); 5 tickets along the PRD capabilities; track A of docs/plans/PARALLEL.md; awaiting human approval |
| 2026-12-07 | — | Spec approved by the human (wave 3, parallel); built by one Sonnet builder per docs/plans/PARALLEL.md |
| 2026-12-07 | residents-01 | Resident profiles: `residents` table (+ RLS migration, invitations.resident_id), service `src/server/residents`, pages list/new/detail with timeline, Residents nav. Decisions: org-wide resident (no preferred property) is visible to all staff; resident role gets FORBIDDEN on staff services; onboarding_status has an extra `not_invited` start state; audit snapshot keeps only has-ID-last4 flag (redact masks email/phone keys). |
| 2026-12-07 | residents-02 | Duplicate review: indexes migration 0019, `findDuplicates` (phone, email, name+ID last 4; org only; masked phone), `POSSIBLE_DUPLICATE` carried by `PossibleDuplicateError` and returned by the action with the candidates, "Create anyway" resends `confirmDuplicate`. Decision: a confirmed duplicate writes ONE audit row, `resident.duplicate_confirmed` (instead of created + confirmed), to keep invariant 6 (one row per mutation) and the sweep's one-row rule. Candidates are org-wide (not property-scoped), as the spec's duplicate review says. |
