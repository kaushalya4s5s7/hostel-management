---
type: spec
feature: residents
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/residents/
adrs: [ADR-005, ADR-011, ADR-016]
requirements: [F4.1, F4.2, F4.3, F4.4, N6]
---

# Spec: Residents

## Problem and why now
Beds exist, but nobody lives in them: allocation (feature 4), billing and the portal all need a
resident record. Operators today re-type the same details and chase ID copies over WhatsApp.
PRD FR-04: a resident profile with contacts and an emergency contact, identity and agreement
documents with a verification status, and an invitation the resident can complete themselves
and resume, with duplicate review and minimal identity data. Fixed when a warden can register
a resident, the resident finishes onboarding from a link (even after closing the tab), the
owner verifies their ID, and nobody outside that organisation can ever fetch the file.

## Scope
- **In:**
  - resident profiles (create, edit, list, detail with timeline);
  - duplicate review;
  - private file storage (S3 in production, local in dev and test) with presigned upload and
    download;
  - documents and their verification status;
  - the resident invitation;
  - resumable self-onboarding and the resident's portal profile;
  - demo seed data for features 2 and 3.
- **Out (explicitly):**
  - stays, beds and check-in (feature 4);
  - bulk import of residents (feature 12);
  - guardians and safety modules (Phase 2);
  - OCR or automated ID checks;
  - Aadhaar numbers (never stored, N6).

## Behaviour (what, not how)
Headings follow the PRD capability split; the tickets do too.

**F4.1: profile** (`resident.view` / `resident.manage`; warden, admin and owner in property scope; accountant view only)
- **Fields:** full name, phone (E.164, Indian numbers by default), email (optional, lower
  case), emergency contact (name, phone, relation), preferred property, notes.
  - ID document type: none, passport, driving licence, voter ID, PAN or other. Aadhaar is
    never asked for.
  - Only the last 4 characters of the ID are stored.
- **Status:** `prospect` until feature 4 allocates a bed.
- **Residents section in the management shell:**
  - search by name, phone or email; filter by onboarding and verification status;
  - a detail page with the profile, documents and a **timeline** (this resident's audit
    entries, newest first).
- **Scope:** a resident belongs to the organisation. Their *preferred property* puts them in a
  scoped staff member's view, and a staff member scoped elsewhere gets `NOT_FOUND`.
- **Maintenance** has no `resident.view` and gets 404 on the section.

**F4.4: duplicates and minimal data**
- **Possible duplicate:** on create, the same normalised phone, the same email, or the same
  normalised name plus the same ID last 4 within the organisation → `POSSIBLE_DUPLICATE` with
  the candidates (id, name, masked phone, status), only from this organisation.
- **Continue anyway:** "Create anyway" resends with `confirmDuplicate: true`, and the
  decision is audited.
- **Never across organisations:** another organisation's residents are never matched or
  revealed.

**F4.2: documents and verification** (`resident.manage` to upload; `resident.verify` / `document.identity.view` to view ID and verify: owner and admin)
- **Upload:**
  - `requestUpload` returns a presigned POST limited to `MAX_UPLOAD_BYTES` (5 MB) and the
    declared type (PDF, JPEG, PNG or WebP);
  - the browser uploads directly;
  - `confirmUpload` checks the object exists and its first bytes match the type (magic
    number), then marks it `uploaded`;
  - mismatches → `UPLOAD_MISMATCH`, missing → `UPLOAD_MISSING`, a bad type or size up front →
    `FILE_TYPE_NOT_ALLOWED` / `FILE_TOO_LARGE`.
- **Kinds:** `id_proof`, `agreement`, `photo`.
- **Download:** `GET /api/documents/:id` does `authorize()`, then redirects (302) to a 60 s
  presigned GET with `Content-Disposition: attachment` and `nosniff`.
  - Another organisation's document, or one the role may not see → 404.
  - The bytes never pass through the app.
- **Verification:** the resident's status is `pending`, `verified` or `rejected` (with a
  reason), changed by `setVerificationStatus`.
  - A rejected resident can upload again and goes back to `pending` (retry).
  - Every change is audited.
- **Storage backends:**
  - production requires `STORAGE_BACKEND=s3` (env validation);
  - `local` stores files under a git-ignored folder and serves its presigned POST/GET through
    signed, expiring dev-only routes that return 404 in production.

**F4.3: resumable invitation and onboarding**
- **Invite:** `inviteResident(residentId)` emails a link (the resident must have an email,
  else `NO_CONTACT`). Re-sending replaces the link. The link is valid for
  `INVITATION_VALID_DAYS`; the token is stored hashed (same rules as staff invitations).
- **Accept:** opening the link creates or links the person's account and a `resident`
  membership, and sets `residents.user_id`.
  - Accepting twice, or after a refresh, never creates a second account, membership or
    resident (AC of FR-04).
  - An existing account must be signed in as the invited email.
- **Onboarding wizard** in the resident portal, three steps:
  1. confirm details and the emergency contact;
  2. upload the ID and agreement;
  3. acknowledge the house rules.
  Each step saves on "Next" (`onboarding_status`: invited → in_progress → submitted); closing
  the tab and coming back resumes at the first unfinished step.
- **After onboarding:** "submitted" shows in staff lists, and verification is then the
  owner's or admin's.
- **Resident's own profile** (`resident.manage` ◐ own): a limited set of fields (phone,
  emergency contact, email change not allowed here).

**Demo** (extends ticket identity-and-access-10's seed):
- `pnpm db:seed-demo` also creates one demo property with 2 blocks, 3 room types with rates,
  12 rooms and 30 beds in mixed conditions;
- 8 residents in mixed onboarding and verification states, without real documents;
- the demo resident account is linked to one of them.

**Audit:**
- every write is audited;
- document views are logged (`document.viewed`) for ID proofs;
- `AUDIT_ACTIONS` gains the new actions.

## Acceptance criteria
- AC1: (F4.1) A warden in scope creates a resident with valid fields → listed, detail shows the
  profile and a timeline entry `resident.created`; invalid phone/email → `VALIDATION_FAILED`
  with field errors; an ID number longer than 4 characters is never stored (only last 4).
- AC2: (F4.1, scope) A warden scoped to P1 can't see or edit a resident whose preferred property
  is P2 (`NOT_FOUND`); maintenance gets 404 on the Residents section and `FORBIDDEN` on actions;
  an accountant can view but not edit.
- AC3: (F4.4) Same phone, same email, or same name + ID last 4 in the same organisation →
  `POSSIBLE_DUPLICATE` listing only this organisation's candidates; with `confirmDuplicate` the
  resident is created and the decision audited; an identical resident in another organisation
  never matches.
- AC4: (F4.2) `requestUpload` refuses a disallowed type or a size over the limit; `confirmUpload`
  refuses a file whose first bytes don't match its type (a `.png` that is really HTML) and a
  missing object; an accepted file is `uploaded` and linked to the resident.
- AC5: (F4.2, FR-04 AC) Downloading a document as another organisation's owner, as a warden
  for an ID proof, or signed out → 404; an authorised download is a 302 to a presigned URL that
  expires in 60 s with attachment disposition; viewing an ID proof writes `document.viewed`.
- AC6: (F4.2) Verify and reject (reason required) are owner/admin only, audited with
  before/after; a rejected resident who uploads a new ID returns to `pending`.
- AC7: (F4.3, FR-04 AC) Accepting an invitation twice, concurrently, or after a refresh yields
  exactly one account, one resident membership and the same resident; a re-sent invitation
  invalidates the old link; an expired link → `INVITE_EXPIRED`.
- AC8: (F4.3) Onboarding saved at step 2 and resumed in a new session continues at step 2 with
  the earlier answers; submitting sets `submitted`; a resident can't read or change another
  resident's record (`NOT_FOUND`).
- AC9: (storage) With `APP_ENV=production` the server refuses to start unless
  `STORAGE_BACKEND=s3` and `S3_BUCKET` are set; the local backend's routes return 404 in
  production; storage keys are `org/<orgId>/<uuid>` and never contain a file name.
- AC10: (isolation, audit) Every new action with another organisation's ids → `NOT_FOUND`, nothing
  changes; new tables have RLS; each write writes one complete audit row; the cross-tenant
  sweep lists every new action.
- AC11: (demo) After `pnpm db:seed-demo`, the demo organisation has the property, 30 beds and 8
  residents; seeding twice changes nothing; the demo resident sees their own profile.

## Edge cases and failure modes
- **Upload interrupted:** a `pending_upload` document that is never confirmed stays pending and
  is not shown as a file. Feature 5's job runner will sweep it.
- **Same file confirmed twice:** the second confirm returns the same document (idempotent).
- **Resident deleted:** never; a profile can only be archived later (feature 7 / checkout).
- **Invitation sent to a typo email:** staff fix the email and re-send; the old link dies.
- **Large lists:** a resident list of 5,000 is paged (20 per page, `PAGE_SIZE`) and searched
  with indexed columns.

## Non-functional
- **Speed:** p95 under 300 ms server time for list and detail reads.
- **Privacy (N6):** full ID numbers, Aadhaar and file contents never appear in logs, audit
  `before`/`after` or URLs. The presigned URL is never logged.
- **Limits:** `MAX_UPLOAD_BYTES` and the storage variables come from the env module (doc 09
  §9.5 rows already listed).
- **Accessibility:** 320 px, keyboard, labelled fields, and every error next to its field.

## Decisions
- **Scope:** residents are scoped to staff through `preferred_property_id`. Once feature 4
  exists, the property of their active stay takes precedence.
- **Local storage backend:** signed, expiring dev routes (`/api/dev-storage/*`, 404 in
  production) emulate presigned POST/GET, so the browser flow is the same as S3.
- **Infra (deploy step):** a private S3 bucket in ap-south-1 (block public access, SSE-S3,
  CORS POST from the app origin) and an `s3:PutObject`/`GetObject` policy on
  `hostel-amplify-compute` for `org/*`.
