---
type: ticket
id: maintenance-03
feature: maintenance
status: ready-for-agent
spec: docs/specs/maintenance.md
depends_on: [maintenance-02]
acs: [AC9, AC10]
---

# 03 Resident complaints in the portal, and photos (F12.1, F12 AC, F15.1)

A resident reports a broken fan with a photo from their phone, then sees who took it and how
it was resolved, and confirms or reopens it.

## Steps
- **Resident raise:** `createTicket` for the resident role.
  - Their resident record comes from `residents.user_id = ctx.userId` (no record →
    `NOT_FOUND`).
  - The property is `preferred_property_id`; without one → `RESIDENT_NO_PROPERTY` (new code,
    409).
  - The ticket is linked to the resident record; the "where" note is free text; idempotency
    key.
- **Resident actions:** `confirmResolution` (resolved → closed) and `reopenTicket` on their own
  ticket. Everything else → `FORBIDDEN`.
- **Portal pages:**
  - `/portal/complaints`: own list, newest first, with status text;
  - `/portal/complaints/new`: mobile form at 320 px;
  - `/portal/complaints/[ticketId]`: status, assignee name and team, resolution note,
    `resolved_at`, timeline, photos, and the confirm/reopen buttons;
  - each page uses `getPortalCtx`;
  - append "Complaints" to `PORTAL_NAV`.
- **Photos:**
  - `requestTicketPhotoUpload` / `confirmTicketPhotoUpload` in `src/server/maintenance/photos.ts`
    use `src/server/files` (`getStorage`, `newStorageKey`, `matchesContentType`);
  - JPEG/PNG/WebP only, so PDF → `FILE_TYPE_NOT_ALLOWED`;
  - at most `TICKET_MAX_PHOTOS` confirmed photos → `TOO_MANY_PHOTOS` (new code, 409);
  - only while not closed;
  - who may add: the raiser, the linked resident, the assignee, triage roles;
  - confirm is idempotent; audit `ticket.photo_added` on confirm.
- **Schema:** a migration widens `documents_owner_type_valid` to `('resident', 'ticket')`. Edit
  the check in the track A block of `schema.ts`; never edit migration 0017.
- **Route:** `GET /api/ticket-photos/[documentId]?org=<slug>` (copy the shape of
  `src/app/api/documents/[documentId]/route.ts`).
  - It calls `authorize(ticket.view)` on the owning ticket, then a 302 to a 60 s presigned GET
    with attachment and nosniff.
  - Every refusal is the same 404.
- **UI:** a photo control on the staff detail page and the portal (reuse
  `src/components/residents/upload-control.tsx` behaviour; copy it into
  `src/components/maintenance/` if it can't take a different action pair without changing
  residents code).
- **Env:** append `TICKET_MAX_PHOTOS` (default 3) to `env.ts`, `.env.example`, the README and doc
  09 §9.5.
- **Tests:**
  - `tests/db/maintenance-portal.test.ts` (AC9);
  - `tests/db/maintenance-photos.test.ts` (AC10: types, size, limit, mismatch with the local
    backend, closed ticket, the route as each role and another organisation, and
    `/api/documents/:id` 404 for a ticket photo).

## Notes
- **Files:**
  - `src/server/maintenance/**`;
  - `src/app/portal/complaints/**`;
  - `src/app/api/ticket-photos/[documentId]/route.ts`;
  - `src/components/maintenance/**`;
  - `src/components/shell/nav-items.ts` (`PORTAL_NAV` append, icon);
  - `src/server/db/schema.ts` (one check in the residents block) and a new `drizzle/` migration;
  - `src/server/errors.ts`, `src/server/audit/actions.ts`, `src/server/env.ts`,
    `.env.example`, README, doc 09 §9.5 (append);
  - `tests/db/maintenance-portal.test.ts`, `tests/db/maintenance-photos.test.ts`.
- **Read-only, never changed:** `src/server/residents/**`, `src/server/files/**` and
  `/api/documents`. Residents code already filters `owner_type = 'resident'`.
- **Clash watch:** `allocation-and-check-in` may add a "My room" item to `PORTAL_NAV`; keep both
  as appended lines. No stay is read: the property is the preferred property (spec Scope).
