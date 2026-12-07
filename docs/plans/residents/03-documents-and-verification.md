---
type: ticket
id: residents-03
feature: residents
status: ready-for-agent
spec: docs/specs/residents.md
depends_on: [residents-01]
acs: [AC4, AC5, AC6, AC9]
---

# 03 Private file storage, documents and verification (F4.2)

## Steps
- **`src/server/files/`:** a `FileStorage` interface (ADR-011).
  - `s3` backend: `@aws-sdk/s3-presigned-post` + `@aws-sdk/s3-request-presigner`. This is a
    dependency in line with ADR-011, so no new ADR. Keys are `org/<orgId>/<uuid>`.
  - `local` backend: files under a git-ignored `.storage/`, with signed expiring dev routes
    `/api/dev-storage/upload` and `/api/dev-storage/download` that return 404 when
    `APP_ENV=production`.
  - Env (appended): `STORAGE_BACKEND`, `S3_BUCKET`, `AWS_REGION`, `MAX_UPLOAD_BYTES`.
    Production requires s3 + bucket.
- **`documents` table** (doc 04 §4.2.3) with RLS.
- **`requestUpload` / `confirmUpload`:** magic-number check for PDF, JPEG, PNG and WebP;
  idempotent confirm.
- **Route:** `GET /api/documents/[documentId]`: `authorize()` (ID proofs need
  `document.identity.view`), then a 302 to a 60 s presigned GET with attachment disposition
  and nosniff. Viewing an ID proof is audited as `document.viewed`.
- **`setVerificationStatus`:** `resident.verify`; a reason is required to reject; audited
  before/after. A new ID upload after a rejection sets the status back to `pending`.
- **UI:** a documents panel on the resident detail page: upload (type and size checked in the
  browser too), the list, download links, and verify/reject for owner and admin.
- **Tests:** AC4, AC5, AC6 and AC9, run on the local backend. Assert the presigned
  conditions by building the S3 POST policy with fake credentials; never call AWS.
