---
type: ticket
id: resident-portal-03
feature: resident-portal
status: ready-for-agent
spec: docs/specs/resident-portal.md
depends_on: [resident-portal-01]
acs: [AC8]
---

# 03 Documents: the resident's own documents with download (F15.1 agreements)

The resident lists and downloads their own agreement, ID proof and photo; other residents'
documents stay a 404.

## Steps
- `listDocuments` already admits a resident for their own record; set `canDownload` true for
  the resident's own documents (remove the "no download in Phase 1" rule).
- `authorizeDownload` (`src/server/residents/documents.ts`): admit the resident through
  `loadResidentOwnOrStaff` (ownership decides), keep `document.viewed` for an ID proof, keep
  every refusal `NOT_FOUND`.
- `GET /api/documents/:documentId` (`src/app/api/documents/[documentId]/route.ts`): resolve
  a resident through the portal context when the session has no staff membership in `org`,
  as `/api/ticket-photos` and `/api/invoices/:id/pdf` do; one 404 body for every refusal.
- **Page** `/portal/documents` (+ `loading.tsx`): own documents with kind label, file name,
  date, status text, Download; links to Invoices and Receipts (`/portal/receipts` may 404
  until ticket 05: link only if the route exists, or add it in ticket 05); the settlement
  statement link only when feature 7 has merged (leave a `TODO(feature 7)` free seam, not a
  dead link).
- **Tests:** `tests/db/portal-documents.test.ts` (AC8): own agreement 302 and attachment
  name, own ID proof 302 + one `document.viewed`, another resident's / another
  organisation's / pending / unknown → identical 404 bodies; former within window 302, ended
  404 (reuses ticket 01's fixtures). `tests/db/residents-documents.test.ts` stays unchanged
  and green.

## Notes
- **Shared files:** `src/server/residents/documents.ts`, the documents route.
- The residents spec said a resident has no download of their own documents in Phase 1; this
  replaces it (A143, [added]). Update the residents spec's note only through the coordinator
  (the spec is approved and frozen); record it in this feature's docs ticket.
