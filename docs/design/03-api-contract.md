# 3. API Contract

The single source for tests and the evaluator. UI mutations are **server actions** (ADR-018);
**route handlers** exist only where HTTP itself is the contract (webhooks, files, exports,
jobs, health, auth). Ids → doc 01; data model → doc 04. Anything beyond the PRD is tagged
**[added]**.

## 3.1 Request path

```
Browser ─► CloudFront/WAF ─► proxy.ts ─► entry point ─► getCtx() ─► Zod ─► authorize() ─► entitlements ─► service
            │ 429 (WAF)        │ redirect /sign-in      │ 401/404     │ 400   │ 404/403        │ 403 read_only
                               │ X-Request-ID
```
- **Identity:** Better Auth session cookie only (httpOnly, Secure, SameSite=Lax). Never a header
  or body field.
- **Org context:** the URL segment `/o/[orgSlug]/…` for staff, `/portal` for residents (org taken
  from the resident's membership). A slug the user isn't a member of → **404**.
- **`X-Request-ID` [added] A3:** accepted if it matches `^[A-Za-z0-9-]{1,64}$`, otherwise
  generated; echoed on every response and in every log line.

## 3.2 Server action result type

Every server action returns:
```ts
type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ErrorCode; message: string; fieldErrors?: Record<string, string[]> } };
```
- `message` is user-facing plain language (PRD §11); `code` is stable for tests.
- Inputs are parsed by the module's Zod schema. Unknown fields are rejected; strings are
  trimmed; money arrives in **paise (integer)**; dates as `YYYY-MM-DD`.
- Mutations that can be retried by a double click or a network retry take an `idempotencyKey`
  (UUID) where noted ✱ (ADR-008).

## 3.3 Server actions by module

`Perm` = the permission checked by `authorize()` (matrix in §3.5). Common errors on every
action: `UNAUTHENTICATED`, `NOT_FOUND` (foreign or unseen resource), `FORBIDDEN`,
`VALIDATION_FAILED`, `ORG_READ_ONLY`, `INTERNAL`.

### Identity and access (F1.4, F14, N3)
| Action | Perm | Input (summary) | Specific errors |
|---|---|---|---|
| `signUpOwner` | public | name, email, password, orgName | `EMAIL_TAKEN`, `WEAK_PASSWORD`, `RATE_LIMITED` |
| `inviteStaff` | `staff.manage` | email, role, propertyIds[] / allProperties | `ALREADY_MEMBER`, `ROLE_NOT_ASSIGNABLE` (can't grant above own role) |
| `acceptInvitation` | token | token, name, password | `INVITE_INVALID`, `INVITE_EXPIRED`, `INVITE_USED`, `INVITE_EMAIL_MISMATCH` |
| `changeMemberRole`, `setMemberProperties` (feature 2) | `staff.manage` | membershipId, … | `LAST_OWNER` (an org keeps ≥ 1 owner), `ROLE_NOT_ASSIGNABLE` (can't grant above own role), `ALREADY_MEMBER` (already holds that role here); admin on an owner → `FORBIDDEN`; promotion to owner/admin caps that user's sessions at 12 h |
| `revokeMember` | `staff.manage` | membershipId, reason (required) | `LAST_OWNER`; admin on an owner → `FORBIDDEN`; ends all of that user's sessions (F14.2, ADR-021) |
| `switchActiveRole` | member | membershipId | `NOT_FOUND` unless the caller's own active staff membership in this org |
| `enableMfa`, `verifyMfa`, `disableMfa` | self | password (enable, disable), TOTP or backup code (verify) | `MFA_REQUIRED` (owner/admin in a non-demo org or a platform role can't disable). Served by Better Auth's two-factor routes, called from the browser: `/two-factor/enable`, `/two-factor/verify-totp` (enrolment and sign-in), `/two-factor/verify-backup-code` (sign-in), `/two-factor/disable` |

Auth endpoints (sign-in, sign-out, verify email, reset by email OTP, 2FA) are Better Auth
routes under `/api/auth/*`, with rate limits from doc 02 §2.8.

| Demo and platform (identity-and-access-10) | Who | Input | Answers |
|---|---|---|---|
| `POST /api/auth/demo/sign-in` ("Try the demo as …") | public, only with `DEMO_MODE=true` | `{ role }` (an organisation role) | 200 + session cookie; 404 when `DEMO_MODE` is off or the demo account isn't in its seeded state; 400 `VALIDATION_FAILED` for another role; 429 per client address like sign-in (`SIGN_IN_MAX_PER_IP`) |
| Demo accounts on `/change-password`, `/two-factor/enable`, `/update-user`, `/list-sessions`, `/revoke-session(s)`, `/revoke-other-sessions` | demo account | — | 403 `FORBIDDEN`; `/change-email` is 404 for every account |
| `pnpm db:seed-demo` / `pnpm platform:grant <email> <role>` | operator (CLI, as app_rw) | — | exit 0; grant: exit 1 with a message for an unknown or unverified email, a demo account or an unknown role, exit 2 for wrong usage |

### Properties and inventory (F1, F2)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `createProperty`, `updateProperty` | `property.manage` | name, code, address, timezone, mode, policies (late fee in rupees, stored as paise) | `CODE_TAKEN`, `PLAN_LIMIT_PROPERTIES`; `updateProperty` on an archived property → `INVALID_TRANSITION` |
| `archiveProperty` | `property.manage` | propertyId, reason | `HAS_ACTIVE_STAYS`, `INVALID_TRANSITION` (already archived) |
| `setMemberProperties` | `staff.manage` | membershipId, allProperties, propertyIds[] | `NOT_FOUND` (a property of another organisation); owners and admins always hold every property (`VALIDATION_FAILED`) |
| `upsertBlock`, `upsertFloor`, `upsertRoomType`, `setRateCard` | `inventory.manage` | propertyId, [id to rename], name / label + level / name + capacity + amenities / rent + deposit (rupees) + effectiveFrom | `NAME_TAKEN`, `RATE_DATE_TAKEN`; any write on an archived property → `INVALID_TRANSITION` |
| `createRoom` (+ beds), `addBeds` | `inventory.manage` | propertyId, number, roomTypeId, blockId?, floorId?, bedCodes[], confirmOverCapacity | `ROOM_NUMBER_TAKEN`, `BED_CODE_TAKEN`, `PLAN_LIMIT_BEDS`; more beds than the type's capacity without `confirmOverCapacity` → `VALIDATION_FAILED` (field `confirmOverCapacity`); at most `MAX_BEDS_PER_ROOM` beds |
| `setBedCondition` | `inventory.condition` | bedId, condition, reason | `BED_OCCUPIED` (can't block an occupied bed), `INVALID_TRANSITION` (archived bed or property) |
| `archiveBed` | `inventory.manage` | bedId, reason | `BED_OCCUPIED` |

Reads (`property.view`, every staff role in its property scope): `listProperties` (counts in
one aggregate, archived on request), `getProperty`, `listStructure`, `listRoomTypes`,
`currentRate`, `listRooms`, `boardFor` (filters `state`, `blockId`, `floorId`: anything else →
`VALIDATION_FAILED`). A property outside the caller's scope or organisation is `NOT_FOUND`.
`bedAllocatable(tx, bedId)` is the service function feature 4's hold and assign call.

### Residents and documents (F4)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `createResident` ✱ | `resident.manage` | name, phone, email, emergency contact, idDocType, idNumber (only the last 4 are kept), confirmDuplicate | `POSSIBLE_DUPLICATE` (409; candidates id, name, masked phone, status, this organisation only; resend with `confirmDuplicate`, then one `resident.duplicate_confirmed` audit row replaces `resident.created`) |
| `updateResident` | `resident.manage` or self (limited fields) | … | — |
| `inviteResident` | `resident.manage` | residentId | `NO_CONTACT`, `ALREADY_MEMBER`, `CONFLICT` (another pending invitation uses the email) |
| `completeOnboarding` | resident self | step 1 details · step 2 ID type/number (ID proof and agreement uploaded first) · step 3 rules ack | resumable: each step saves (`onboarding_status` invited → in_progress → submitted); `INVALID_TRANSITION` to skip a step or after submission |
| `requestUpload` | owner of the target record's perm | ownerType, ownerId, kind, fileName, contentType, size | `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE` |
| `confirmUpload` | same | documentId | `UPLOAD_MISSING`, `UPLOAD_MISMATCH` (422; first bytes don't match the type); idempotent; a new ID proof after a rejection returns the verification to `pending` |
| `setVerificationStatus` | `resident.verify` | residentId, status, reason | — |

### Allocation and check-in (F3, F6)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `holdBed` | `allocation.manage` | residentId, bedId, startDate (today or later in the property's time zone), hours? (1–720; default the property's `hold_hours`) | `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`, `RESIDENT_HAS_HOLD` **[added]**; the same resident holding the same bed again returns the live hold (`existing: true`); a hold past `hold_expires_at` is vacant for every reader (lazy expiry) |
| `assignBed` ✱ | `allocation.manage` | residentId, bedId, startDate, monthlyRatePaise, depositPaise, billingCycle, idempotencyKey | `BED_NOT_SELLABLE`, `BED_UNAVAILABLE` ("This bed was just taken. Pick another bed."), `RESIDENT_HAS_STAY`; closes the resident's own hold on the bed |
| `cancelAllocation` | `allocation.manage` | stayId, reason | `ALREADY_CHECKED_IN`, `INVALID_TRANSITION` (already cancelled, expired or ended) |
| `transferResident` ✱ | `allocation.manage` | stayId, toBedId, effectiveDate? (today by default), reason, newRatePaise?, idempotencyKey | `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`, `EFFECTIVE_DATE_INVALID`, `BACKDATE_NOT_ALLOWED`, `INVALID_TRANSITION` (an expected arrival or a stay that isn't current), `VALIDATION_FAILED` (no reason, same bed) |
| `checkIn` ✱ | `allocation.checkin` | stayId, arrivalDate? (today by default), rulesAck (must be true), keysIssued, idempotencyKey | `ALREADY_CHECKED_IN`, `BACKDATE_NOT_ALLOWED` (403: an earlier date needs `stay.backdate`), `INVALID_TRANSITION` (a hold, or not current), `BED_UNAVAILABLE`, `VALIDATION_FAILED` (rules not acknowledged, future date) |

### Billing (F7)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `setBillingSettings` | `billing.configure` | propertyId, cycleStartMonth (1–12) | `VALIDATION_FAILED`, `INVALID_TRANSITION` (archived property); a month already in force changes and audits nothing |
| `upsertChargeTemplate`, `archiveChargeTemplate` | `billing.configure` | propertyId or templateId, name, kind (fee/extra/discount/concession), monthlyPaise > 0 / templateId | `NAME_TAKEN` (an active template of the property has the name), `INVALID_TRANSITION` (archived) |
| `addStayCharge` ✱, `endStayCharge` | `billing.configure` | stayId, templateId or (kind, description, monthlyPaise), effectiveFrom, effectiveTo?, idempotencyKey / stayChargeId, effectiveTo | `VALIDATION_FAILED` (amount, dates, a start before the stay), `INVALID_TRANSITION` (a hold, an ended or cancelled stay, an archived template, a charge that already ended); `addStayCharge` answers `billedThrough` |
| `previewCycleRun`, `startCycleRun`, `continueCycleRun` | `billing.run` | propertyId, periodStart / runId | `VALIDATION_FAILED` (not a billing day, or after the next period start), `INVALID_TRANSITION` (archived property). **`RUN_EXISTS` is dropped**: a run that is queued or running is returned as it is (`existing: true`); a finished one starts again as a new pass |
| `issueAdhocInvoice` ✱ | `billing.invoice` | residentId, propertyId, dueDate, lines[1–20] (kind, description, amountPaise, templateId?), idempotencyKey | `VALIDATION_FAILED` (a negative total, a past due date, a resident without a checked-in stay in the property) |
| `createAdjustment` ✱ | `billing.adjust` | invoiceId, lineKind (rent/fee/extra), amountPaise (±), reason, idempotencyKey | `ADJUSTMENT_EXCEEDS_TOTAL`, `INVALID_TRANSITION`. **`NEEDS_APPROVAL` is a result, not an error**: at or above `APPROVAL_THRESHOLD_PAISE` (A6) the action answers `{ status: "pending_approval", correctionId }` |
| `voidInvoice` | `billing.adjust` | invoiceId, reason, idempotencyKey? | `HAS_ADJUSTMENTS` (void them first), `HAS_PAYMENTS` (an invoice with live allocations), `INVALID_TRANSITION` (already void or waiting); the same threshold rule, by the invoice's total |
| `approveCorrection`, `rejectCorrection` | `billing.adjust` | correctionId, note? / reason | `SELF_APPROVAL_NOT_ALLOWED` (403: the requester), `INVALID_TRANSITION` (already decided), and the rules of the correction re-checked under lock |

### Payments and ledger (F8, F9)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `recordOfflinePayment` ✱ | `payment.record` (staff) | residentId, propertyId?, amountPaise, method (cash/bank_transfer/upi_offline), receivedOn, reference (bank/UPI), note?, proofDocumentId?, invoiceIds?, idempotencyKey | `VALIDATION_FAILED` (amount, a future date, a missing reference, no stay in the property), `NOT_FOUND` (another organisation's or property's ids, an invoice that isn't the resident's open one) |
| `previewAllocation` | `payment.record` (staff) | residentId, propertyId, amountPaise?, invoiceIds? | Read-only: the open invoices and how an amount would be applied |
| `startOnlinePayment` ✱ | `payment.record` (resident self) | invoiceIds?, amountPaise?, idempotencyKey | `NOTHING_DUE`, `PROVIDER_UNAVAILABLE` (offline path still available), `FORBIDDEN` (staff); returns the checkout URL |
| `requestProofUpload`, `confirmProofUpload` | `payment.record` (resident self) | file name, type, size / documentId | `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `UPLOAD_MISSING`, `UPLOAD_MISMATCH` |
| `submitPaymentClaim` ✱ | `payment.record` (resident self) | amountPaise, method, paidOn, reference, note?, proofDocumentId, idempotencyKey | `TOO_MANY_CLAIMS`, `VALIDATION_FAILED` |
| `reviewPaymentProof` | `payment.record` (staff) | paymentId, decision (accept/reject), note (required to reject) | `INVALID_TRANSITION` (already reviewed) |
| `reversePayment` | `payment.reverse` | paymentId, reason | `ALREADY_REVERSED`, `INVALID_TRANSITION` (an online payment: only a verified provider event reverses it); posts a reversing ledger transaction and releases the allocations |
| `syncProviderSettlements` | `reconciliation.manage` | from, to (≤ 31 days, not after today) | `VALIDATION_FAILED`, `PROVIDER_UNAVAILABLE`; stores only this organisation's rows |
| `matchProviderSettlement` | `reconciliation.manage` | settlementId, paymentId | `ALREADY_MATCHED`, `SETTLEMENT_AMOUNT_MISMATCH`, `INVALID_TRANSITION` (an offline payment); renamed from `matchSettlement` (the glossary keeps "settlement" for checkout) |

`AMOUNT_INVALID` is dropped: an invalid amount is `VALIDATION_FAILED` with a field error, as in billing.

### Checkout and settlement (F10)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `submitNotice` ✱ | resident self or `checkout.manage` | stayId?, intendedExitDate?, reason (required for staff), idempotencyKey | `NOTICE_EXISTS`, `INVALID_TRANSITION` |
| `withdrawNotice` | same (a resident only their own) | noticeId, reason | `INVALID_TRANSITION` (after exit, twice, or a submitted settlement) |
| `confirmExit` ✱ | `checkout.manage` | stayId, exitDate?, keysReturned, note?, idempotencyKey | `NOTICE_REQUIRED`, `BACKDATE_NOT_ALLOWED`, `INVALID_TRANSITION` (`SETTLEMENT_PENDING` is dropped: exit never waits for the settlement) |
| `prepareSettlement` | `checkout.manage` | stayId, inspection, deductions[], disputeResponse? | `DEDUCTIONS_EXCEED_DEPOSIT`, `INVALID_TRANSITION` |
| `requestSettlementEvidenceUpload`, `confirmSettlementEvidenceUpload` | `checkout.manage` | settlementId, fileName, contentType, sizeBytes / documentId | `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `TOO_MANY_FILES`, `UPLOAD_MISSING`, `UPLOAD_MISMATCH` |
| `submitSettlement` (was `submitForApproval`) | `checkout.manage` | settlementId, note? | `EXIT_NOT_CONFIRMED`, `DEDUCTIONS_EXCEED_DEPOSIT`, `VALIDATION_FAILED` (no inspection) |
| `disputeSettlement` | resident self | settlementId, reason | `INVALID_TRANSITION`, `FORBIDDEN` (staff) |
| `returnSettlement` | `settlement.approve` | settlementId, reason | `INVALID_TRANSITION` |
| `approveSettlement` | `settlement.approve` | settlementId, expectedRefundablePaise, note? | `SETTLEMENT_CHANGED`, `SELF_APPROVAL_NOT_ALLOWED` (≥ threshold), `INVALID_TRANSITION`; posts the `settlement` ledger transaction |
| `recordRefund` ✱ | `settlement.refund` | settlementId, amountPaise (= refundable), method, reference, paidOn, idempotencyKey | `REFUND_EXCEEDS_BALANCE`, `ALREADY_REFUNDED`, `NOT_APPROVED`; posts the `refund` ledger transaction |

`GET /api/settlement-evidence/:documentId?org=<slug>`: `checkout.view` on the settlement, 302 to a 60 s presigned attachment; every refusal is the same 404 (a resident sees evidence only once the settlement is submitted; a support operator never).

### Expenses, maintenance, tasks, communications (F11–F14)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `recordExpense` ✱ | `expense.manage` | **[A134, A135]** propertyId, category (fixed list), vendor, amountPaise, spentOn, mode, description?, idempotencyKey | `VALIDATION_FAILED`, `NOT_FOUND`, `INVALID_TRANSITION` (archived property) |
| `voidExpense` | `expense.manage` | **[A135]** expenseId, reason | `INVALID_TRANSITION` (already void), `NOT_FOUND` |
| `requestExpenseReceiptUpload` / `confirmExpenseReceiptUpload` | `expense.manage` | **[A135]** expenseId, fileName, contentType, sizeBytes / documentId | `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `UPLOAD_MISSING`, `UPLOAD_MISMATCH`, `INVALID_TRANSITION` (a receipt exists, or void) |
| `continueReportExports` | `report.export` | **[A136]** — (kicks the member's queued report exports) | — |
| `createTicket` ✱ | resident self or `ticket.manage` (maintenance: self-assigned) | propertyId, roomId?, bedId?, residentId?, category, priority, title, description, locationNote?, `idempotencyKey` (maintenance feature: `photoIds[]` is replaced by the two-step photo flow below, because a file needs its ticket as owner; a resident's property is their profile's) | `RESIDENT_NO_PROPERTY` (409, "Ask the office to add your property first."), `VALIDATION_FAILED` (room not of the property, bed not of the room), `INVALID_TRANSITION` (archived property), `ORG_READ_ONLY` (also for a resident); emergency → `emergency_routed` event in the transaction, one mail (`ticket_emergency`) per distinct owner/admin/warden of the property plus the assignee after commit |
| `assignTicket` | `ticket.manage` (triage roles) | ticketId, assigneeMembershipId, fromStatus | `ASSIGNEE_NOT_ELIGIBLE` (409; an active maintenance or warden member whose scope covers the property), `INVALID_TRANSITION` (stale `fromStatus`: "This ticket changed meanwhile") |
| `setTicketPriority` | `ticket.manage` (triage roles) | ticketId, priority | `INVALID_TRANSITION` (closed); raising to `emergency` routes it |
| `updateTicketStatus` | `ticket.manage` (assignee or triage roles) | ticketId, fromStatus, `start` / `resolve` + note (required, 1–1,000 characters) | `INVALID_TRANSITION` |
| `closeTicket` | `ticket.manage` (triage roles) | ticketId, fromStatus, reason (duplicate / not_reproducible / withdrawn; required unless resolved), note? | `INVALID_TRANSITION`, `VALIDATION_FAILED` |
| `confirmResolution`, `reopenTicket` | resident self (own ticket); `reopenTicket` also triage roles | ticketId, fromStatus, note / reason | `INVALID_TRANSITION` (reopen only within `TICKET_REOPEN_DAYS` of `resolved_at` / `closed_at`) |
| `requestTicketPhotoUpload`, `confirmTicketPhotoUpload` | `ticket.manage` (the raiser, the linked resident, the assignee, triage roles) | ticketId, fileName, contentType, sizeBytes / documentId | `FILE_TYPE_NOT_ALLOWED` (JPEG/PNG/WebP only), `FILE_TOO_LARGE`, `TOO_MANY_PHOTOS` (409, `TICKET_MAX_PHOTOS`), `UPLOAD_MISSING`, `UPLOAD_MISMATCH`, `INVALID_TRANSITION` (closed ticket); confirm is idempotent |
| `createTask` ✱, `updateTask` | `task.manage` (triage roles) / assignee marks `done` | propertyId, title, details?, assigneeMembershipId, dueOn, ticketId?, `idempotencyKey` / taskId, `done` / `cancel` / `edit` | `ASSIGNEE_NOT_ELIGIBLE`, `VALIDATION_FAILED` (ticket of another property), `INVALID_TRANSITION`, `FORBIDDEN` (the assignee may only mark done) |
| `publishAnnouncement` ✱ | `announcement.publish` | propertyIds[], roles[], title (1–120), body (1–5,000, plain text), `urgent`, `idempotencyKey` (a later time is `scheduleAnnouncement`); the audience is resolved in the transaction (A90) and writes the announcement, one notification and one queued email delivery per recipient, and one audit row `announcement.published`; nothing is sent | `VALIDATION_FAILED` (archived property: field `propertyIds`), `NOT_FOUND` (a property outside the caller's scope or of another organisation), `AUDIENCE_EMPTY` (409), `AUDIENCE_TOO_LARGE` (409, `ANNOUNCEMENT_MAX_RECIPIENTS`), `RATE_LIMITED` (429, `ANNOUNCEMENTS_PER_DAY`; an idempotent retry is never counted), `ORG_READ_ONLY` |
| `previewAudience` | `announcement.publish` | propertyIds[], roles[], `urgent`? | `NOT_FOUND`; returns staff, residents, total, residents without a portal account, and how many will get an email |
| `sendAnnouncementEmails` | `announcement.publish` (scoped like the viewer) | announcementId | `NOT_FOUND`, `ORG_READ_ONLY`; claims one batch of `ANNOUNCEMENT_EMAIL_BATCH` (lease, `SKIP LOCKED`), sends it paced at `MAIL_MAX_PER_SECOND`, returns `{sent, failed, skipped, remaining}`; the announcement page calls it while `remaining > 0` (KD90); a failure is recorded as `MAIL_REJECTED`, `MAIL_UNAVAILABLE` or `NO_ADDRESS`, never the provider's message |
| `retryFailedEmails` | `announcement.publish` | announcementId | `NOT_FOUND`, `ORG_READ_ONLY`; re-queues `failed` deliveries under `MAIL_MAX_ATTEMPTS`, one audit row `announcement.emails_retried` with the count |
| `scheduleAnnouncement` ✱ | `announcement.publish` | the fields of `publishAnnouncement` and `publishAt` (an ISO instant 5 minutes to `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` days ahead) | `VALIDATION_FAILED` (on `publishAt` too), `NOT_FOUND`, `RATE_LIMITED` (waiting ones count), `FORBIDDEN`, `ORG_READ_ONLY`; a retry with the same key returns the first; one audit row `announcement.scheduled`; the job `communications.publish_scheduled` publishes at the time |
| `cancelScheduledAnnouncement` | `announcement.publish` (scoped like the viewer) | scheduledAnnouncementId | `NOT_FOUND`, `INVALID_TRANSITION` (published or failed), `ORG_READ_ONLY`; cancelling twice is a no-op; audit `announcement.schedule_cancelled` |
| `listScheduledAnnouncements` | `announcement.view` | page? | the Scheduled list, an announcement visible only when all its properties are in the viewer's scope |
| `reminderLog` | `ledger.view` at `all`, in scope | invoiceId | `NOT_FOUND`, `FORBIDDEN`; one row per reminder stage with planned date, notification time, email status, reason, attempts and masked address |
| `listReminderFailures` | `ledger.view` at `all`, in scope | page? | `FORBIDDEN`; failed and bounced reminder emails, newest first, with 30-day counts |
| `retryReminderEmails` | `billing.invoice` | invoiceId? | `NOT_FOUND`, `FORBIDDEN`, `ORG_READ_ONLY`; re-queues `failed` reminder emails under `MAIL_MAX_ATTEMPTS`, never `bounced`; one dispatch job when any moved; one audit row `reminders.emails_retried` on every call |
| `markNotificationsRead` | self (any member; a read-only organisation does not stop it) | `ids[]` (1–100) or `all: true` | `NOT_FOUND` (an id that isn't theirs or is in another organisation: nothing changes), `VALIDATION_FAILED` (more than 100) |
| `setNotificationPreference` | self (per organisation; audited as the consent record) | kind, channel, enabled | `CANNOT_DISABLE_ESSENTIAL` (409; in-app for any kind, urgent email), `VALIDATION_FAILED` (unknown kind or channel, or a channel not offered); the same value again is a no-op without an audit row |

### Imports, reports, subscriptions, support (F5, F11, F16, F17)
| Action | Perm | Input | Specific errors |
|---|---|---|---|
| `requestImportUpload` | `import.manage` + the kind's own permission (`inventory.manage`, `resident.manage`, `billing.invoice`; an accountant: opening balances only, else `FORBIDDEN`) | kind, propertyId, fileName, contentType, sizeBytes | `FILE_TYPE_NOT_ALLOWED` (only `.csv`, `.xlsx`), `FILE_TOO_LARGE` (`IMPORT_MAX_BYTES`), `NOT_FOUND` (property outside the scope), `INVALID_TRANSITION` (archived property), `ORG_READ_ONLY`; answers a presigned POST; audit `import_batch.created`. Replaces `createImportBatch` |
| `confirmImportUpload` | `import.manage` | batchId | `UPLOAD_MISSING`, `UPLOAD_MISMATCH` (not a zip, NUL bytes or invalid UTF-8, an `.xlsx` above `IMPORT_MAX_UNCOMPRESSED_BYTES`: the object is deleted), `FILE_TOO_LARGE`; the same bytes as an earlier batch of the kind return that batch with `existing: true` (`FILE_ALREADY_IMPORTED` is not an error any more); no audit row |
| `setImportMapping` | `import.manage` | batchId, mapping header → field; for opening balances cutoverDate, source (≤ 120), note (≤ 500) | `VALIDATION_FAILED` (a required field missing, a field twice, no provenance), `INVALID_TRANSITION`; audit `import_batch.mapped`; re-mapping a validated batch clears its results |
| `runDryRun` | `import.manage` | batchId | `INVALID_TRANSITION`; writes only the batch's own rows; no audit row |
| `setRowResolutions` | `import.manage` | batchId, `resolutions[]` (rowNumber, skip or create) or `all` | `VALIDATION_FAILED` (a row that is not a duplicate), `INVALID_TRANSITION`; audit `import_batch.reviewed` |
| `commitImport` | `import.manage` | batchId, `confirm {count, totalPaise}` (opening balances) | `BATCH_NOT_VALIDATED`, `TOTALS_MISMATCH` (409), `PLAN_LIMIT_BEDS`, `ORG_READ_ONLY`; a batch already committing or committed is returned as it is; audit `import_batch.commit_started`, then `import_batch.committed` or `.failed` from the job |
| `cancelImport`, `continueImport` | `import.manage` | batchId | `INVALID_TRANSITION` (committing, committed, cancelled); audit `import_batch.cancelled`; `continueImport` writes nothing and is the page's poll |
| `requestExport` ✱ | `report.export` (+ the report's own perm) | report (occupancy, vacancy, arrivals, overdue, tickets, expenses), filters (the list's own), format (csv/xlsx/pdf), idempotencyKey **[A136]** | `TOO_MANY_ROWS` (also a PDF above `EXPORT_PDF_MAX_ROWS`), `NOT_FOUND`, `FORBIDDEN` (a support context too) |
| `changePlan` | `platform.manage` | orgId, planCode | `PLAN_BELOW_USAGE` (usage above the new plan's quota), unknown plan → `VALIDATION_FAILED`, `INVALID_TRANSITION` (a closed account) |
| `extendTrial` | `platform.manage` | orgId, days (1 to 30) | `INVALID_TRANSITION` (an active or closed subscription has no trial) |
| `recordRenewal` | `platform.manage` | orgId, periodEnd (a future date) | `INVALID_TRANSITION` (closed) |
| `setSubscriptionStatus` | `platform.manage` | orgId, status (`trialing`/`active`/`read_only`), reason | `INVALID_TRANSITION` (closed) |
| `purgeOrganisation` | `platform.manage` (platform admin, TOTP) | orgId, confirmSlug | `INVALID_TRANSITION` (not closed, or before `purge_after`), `FORBIDDEN` (the demo organisation; an owner or a support operator), `VALIDATION_FAILED` (wrong slug), `NOT_FOUND` (unknown organisation); safe to retry after an interruption |
| `openCase`, `replyToCase` | `support.open` (owner, admin; allowed while read-only) | subject, message (≤ 5,000 chars) / caseId, body | another organisation's case → `NOT_FOUND` |
| `platformReply`, `setCaseStatus` | `support.case` (platform roles) | orgId, caseId, body / status (`open`, `waiting_on_customer`, `resolved`) | unknown organisation or case → `NOT_FOUND` |
| `grantSupportAccess` | `org.owner` | email (must hold a platform role), hours (1 to `SUPPORT_ACCESS_MAX_HOURS`), reason | `CONFLICT` (the operator already has access), `VALIDATION_FAILED` |
| `revokeSupportAccess` | `org.owner` | grantId | another organisation's grant → `NOT_FOUND` |
| `requestOrgExport` | `org.export` (owner; a read: allowed in grace, read-only and closed; a support context gets `FORBIDDEN`) | — | `RATE_LIMITED` (`ORG_EXPORT_MAX_PER_DAY` in 24 h), `TOO_MANY_ROWS` (above `ORG_EXPORT_MAX_ROWS`; contact support); a second request while one runs returns the running export (ADR-008) |
| `requestClosure` | `org.close` (owner; allowed in every status, a read) | confirmSlug (must equal the organisation's slug), reason? (≤ 500 chars) | `VALIDATION_FAILED` (wrong slug), `FORBIDDEN` (not the owner; the demo organisation), `INVALID_TRANSITION` (already closed) |
| `reopenOrganisation` | `org.close` | — | `INVALID_TRANSITION` (not closed, or at or after `purge_after`), `FORBIDDEN` |

Reads (lists, dashboards, detail pages) are server components calling the same services with
the same `authorize()` checks. Lists take `page`, `pageSize` (default 20, max 100, A5), `sort`
(allow-list) and filters (allow-list); bad values → `VALIDATION_FAILED`.

## 3.4 Route handlers (HTTP contract)

| Method + path | Auth | Purpose | Responses |
|---|---|---|---|
| `GET /api/health` | none | Liveness, no dependencies | 200 `{"status":"ok"}` |
| `GET /api/ready` | none | Database (`select 1`) and file storage (a one-byte write under the nil organisation's key, trusted for 60 s) reachable, each within 3 s | 200 `{"status":"ready","checks":{"database":"ok","storage":"ok"}}`; 503 `{"status":"not_ready","checks":{…}}` with the failed check `"failed"`, the cause only in the log |
| `ALL /api/auth/*` | Better Auth | Sign-in/out, verification, OTP reset, 2FA | library-defined; rate limited |
| `POST /api/webhooks/payments/:provider` | provider signature (HMAC on the raw body) | Payment events; only the provider `PAYMENT_PROVIDER` selects is live | 200 `{"status":"applied"\|"no_change"\|"duplicate"\|"ignored"}`, 400 (malformed, or over 64 KB), 401 (bad or missing signature; nothing stored), 404 (unknown or unselected provider), 405 |
| `GET /api/receipts/:paymentId/pdf?org=<slug>` | session + `authorize(ledger.view)` on the payment's property (staff), or the payment's own resident | 302 to a 60 s presigned attachment `RCT-000123.pdf` (rendered once from the snapshot; a reversed payment has its own REVERSED PDF) | 302; 404 for anything unauthorised or without a receipt, the same body each time; 503 `INTERNAL` when storing failed |
| `GET /api/payment-proofs/:documentId?org=<slug>` | session + `ledger.view` in the claim's property scope (audited `document.viewed`), or the claim's resident | 302 to a 60 s presigned attachment | 302; 404 for anything else, a support operator included |
| `POST /api/simulated-provider/checkout/:orderId`, `GET /simulated-checkout/:paymentId` | the signed-in payer | The simulated provider's hosted checkout: Pay, Fail, Pay and send twice; hands a signed event to the webhook handler and answers 303 to `/portal/payments/:id` | 303; 404 unless `PAYMENT_PROVIDER=simulated` and the payment is the payer's; 409 once expired |
| `POST /api/jobs/run` | `Authorization: Bearer <JOB_RUNNER_SECRET>` (constant-time compare) | Process due jobs for ≤ `JOB_BATCH_SECONDS` (ADR-023) | 200 `{"processed":n,"remaining":m}`; 401 with no job touched; **404 when no `JOB_RUNNER_SECRET` is configured** (development, test); 405 for any other method |
| `POST /api/demo/reset` | `Authorization: Bearer <JOB_RUNNER_SECRET>` (constant-time compare) | The nightly demo reset by rotation (release AC7, ADR-017): the demo organisation is retired (`demo-hostels-retired-<YYYYMMDD>`, memberships revoked, subscription closed, audited `demo.retired`), demo sessions and captured demo mail are removed, a fresh demo organisation is seeded under the demo slug, and retired ones older than `DEMO_RETIRED_KEEP_DAYS` are purged | 200 `{"orgId","slug","retiredOrgId"}` (`retiredOrgId: null` on a second call the same day; `orgId: null` while another reset is running); 401 with nothing changed; **404 without `DEMO_MODE=true` or `JOB_RUNNER_SECRET`**; 405 for any other method With `?force=1` it rotates again the same day, under a retired slug that also carries the time (review-round-1 AC3): the live end-to-end suite ends with it |
| `POST /api/mail/events` | SNS signature (certificate only from `sns.<region>.amazonaws.com`) and `TopicArn` = `SES_EVENTS_TOPIC_ARN` | SES bounce and complaint events through SNS (ADR-027): a permanent bounce or complaint marks a `sent` delivery `bounced` inside the tagged organisation | 200 (applied or ignored, so SNS does not retry); 400 (not an SNS document); 403 (bad signature or topic); 404 (no topic configured); 413 (over 256 KB) |
| `GET /api/invoices/:invoiceId/pdf?org=<slug>` | session + `authorize(ledger.view)` on the invoice's property (staff), or the invoice's own resident through the portal context | 302 to a 60 s presigned attachment `INV-000123.pdf` (rendered once from the invoice's snapshot, stored privately; a void invoice has its own VOID-marked PDF) | 302; 404 for anything unauthorised, the same body each time: signed out, without `org`, another organisation, a property outside the scope, a role without `ledger.view`, another resident's invoice, an unknown id; 503 `INTERNAL` when the PDF could not be stored (nothing recorded; a retry works) |
| `GET /api/ticket-photos/:documentId?org=<slug>` | session + `authorize(ticket.view)` on the owning ticket (staff, or a resident through the portal context) | 302 to a 60 s presigned S3 URL (attachment, nosniff) | 302; 404 for anything unauthorised: signed out, without `org`, another organisation, another resident's ticket, an unassigned maintenance member, a pending upload; `/api/documents/:id` never serves a ticket photo |
| `GET /api/documents/:documentId?org=<slug>` | session + `authorize()` (ID proofs need `document.identity.view`) | 302 to a 60 s presigned S3 URL (attachment); the organisation comes from `org` because a person may belong to several; viewing an ID proof is audited `document.viewed` | 302; 404 for anything unauthorised, another organisation's, signed out or without `org` |
| `POST /api/dev-storage/upload`, `GET /api/dev-storage/download` | signed expiring token | **[added]** The local storage backend's stand-in for presigned POST/GET (development and test) | 204 / file; 404 in production |
| `GET /api/org-exports/:exportId?org=<slug>` | session + `authorize(org.export)` (owner) | **[added] A100** 302 to a 60 s presigned URL (attachment, `application/zip`, nosniff) of a ready organisation export no older than `ORG_EXPORT_KEEP_DAYS`; audited `org_export.downloaded` | 302; the same 404 for signed out, without `org`, a non-owner member, a support operator, another organisation's export, a running or failed export, an expired one and a purged organisation |
| `GET /api/exports/:exportId?org=<slug>` | session + `authorize()` on the report's permissions | **[A136]** only the requester; 302 to a 60 s presigned attachment of a ready export within `EXPORT_KEEP_DAYS` (audited `report_export.downloaded`) | 302, 202 `{"status":"pending"}`, the same 404 for everything else |
| `GET /api/expense-receipts/:documentId?org=<slug>` | session + `authorize(report.finance)` on the expense's property | **[A135]** 302 to a 60 s presigned attachment of an expense receipt | 302; the same 404 for signed out, no `org`, another organisation, outside the scope, a role without `report.finance`, a pending upload, an unknown id |
| `GET /api/import-templates/:kind?format=csv\|xlsx&org=<slug>` | session + `authorize(import.manage)` and the kind rule (an accountant: `opening_balances` only; `occupancy` takes a cutover date, bed code, moved-in, rate, deposit agreed and paid; a negative opening balance is an advance credit) | **[added]** the kind's template as an attachment: a header row, one example row (`Example: …`, skipped when it comes back unchanged) and, for XLSX, a Notes sheet | 200; the same 404 for signed out, without `org`, another organisation, a role without the right, an unknown kind or format |
| `GET /api/import-batches/:batchId/report?org=<slug>` | session + `authorize(import.manage)` on the batch's property | **[added]** the import report: a CSV (UTF-8 with a BOM, formula-leading cells prefixed `'`) of every row with outcome, decision, record id, errors and the mapped values; from `validated` on | 200; the same 404 for every refusal and for a batch not yet validated |
| `POST /api/simulated-provider/checkout/:orderId` | session (payer) | **[added] A4** Simulated hosted checkout: pay / fail / send-duplicate, then sends a signed webhook | 303 back to the portal |

## 3.5 Permission matrix (Phase 1 roles, PRD §7) (ADR-005)

`●` allowed within the user's property scope · `◐` own records / own assignments only · `—` denied.

| Permission | owner | admin | warden | accountant | maintenance | resident |
|---|---|---|---|---|---|---|
| `org.owner` (support access) | ● | — | — | — | — | — |
| `org.export` (organisation export; read, allowed while read-only or closed) | ● | — | — | — | — | — |
| `org.close` (close and reopen the account; read, allowed while closed) | ● | — | — | — | — | — |
| `staff.manage` | ● | ● (≤ admin) | — | — | — | — |
| `property.manage` | ● | ● | — | — | — | — |
| `property.view` (properties, blocks, rooms, beds, occupancy board) | ● | ● | ● | ● | ● | — |
| `inventory.manage` | ● | ● | — | — | — | — |
| `inventory.condition` | ● | ● | ● | — | ● | — |
| `resident.view` | ● | ● | ● | ● | — | ◐ |
| `resident.manage` | ● | ● | ● | — | — | ◐ (own profile) |
| `resident.verify` / `document.identity.view` | ● | ● | — | — | — | ◐ |
| `allocation.manage`, `allocation.checkin` | ● | ● | ● | — | — | — |
| `stay.backdate` | ● | ● | — | — | — | — |
| `billing.configure`, `billing.run`, `billing.invoice` | ● | ● | — | ● | — | — |
| `billing.adjust`, `payment.reverse` | ● | — | — | ● | — | — |
| `payment.record` | ● | ● | — | ● | — | ◐ (pay own dues) |
| `reconciliation.manage` | ● | — | — | ● | — | — |
| `ledger.view` | ● | ● | — | ● | — | ◐ |
| `checkout.manage` | ● | ● | ● | — | — | ◐ (own notice, dispute) |
| `settlement.approve`, `settlement.refund` | ● | — | — | ● | — | — |
| `expense.manage`, `report.finance` | ● | — | — | ● | — | — |
| `report.operations`, `report.export` | ● | ● | ● (ops only) | ● | — | — |
| `ticket.manage` | ● | ● | ● | — | ◐ (assigned) | ◐ (own) |
| `task.manage` | ● | ● | ● | — | ◐ (assigned) | — |
| `announcement.publish` | ● | ● | ● | — | — | — |
| `import.manage` | ● | ● | — | ● (balances) | — | — |
| `audit.view` (activity) | ● | ● | — | — | — | — |
| `support.open` (plan & usage, support cases; allowed while read-only) | ● | ● | — | — | — | — |
| `ticket.view` (tickets, their photos and timeline; read) | ● | ● | ● | — | ◐ (assigned) | ◐ (own) |
| `task.view` (read) | ● | ● | ● | — | ◐ (assigned) | — |
| `announcement.view` (announcements and their delivery log; read) | ● | ● | ● | — | — | — |
| `checkout.view` (notices, settlements, evidence; read; **[added]** A120) | ● | ● | ● | ● | — | ◐ (own) |

Platform roles are outside org scope: `platform_admin` → `platform.manage`, `support.case`;
`support_operator` → `support.case`, plus org data **only** through an active, unexpired
`support_access_grant` (read-only, audited, F17.3). Owners do **not** automatically see
health or safeguarding data (PRD §7). Those modules are Phase 2, so the matrix leaves room
for them.

F14 AC: `maintenance` holds no `resident.view`, `document.identity.view`, `ledger.view` or
`report.finance`, so financial and identity records are denied.

## 3.6 Error model

Route handlers return `{"error": {"code": "<ERROR_CODE>", "message": "<message>", "details"?: {...}}}`
(spec `foundation` AC7; `src/server/errors.ts` `route()`). Server actions return the `Result`
failure shape (§3.2) through `action()`. Both use the same codes:

| Code | HTTP (routes) | When |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Schema failure; `details`/`fieldErrors` per field |
| `UNAUTHENTICATED` | 401 | No or expired session; bad webhook signature; bad job secret |
| `FORBIDDEN` | 403 | Visible resource, missing permission |
| `ORG_READ_ONLY` | 403 | Subscription in read-only (exports still allowed, F17.3) |
| `NOT_FOUND` | 404 | Missing **or** in another org/property/outside own records (never 403) |
| `CONFLICT` codes (`BED_UNAVAILABLE`, `ALREADY_REFUNDED`, `INVALID_TRANSITION`, …) | 409 | Business rule or race lost |
| `BED_NOT_SELLABLE`, `RESIDENT_HAS_STAY`, `RESIDENT_HAS_HOLD` **[added]**, `ALREADY_CHECKED_IN`, `EFFECTIVE_DATE_INVALID` | 409 | Allocation: a bed that isn't ready or is archived; a resident who already has a bed or a live hold; a second check-in; a transfer date outside the stay (allocation-and-check-in) |
| `BACKDATE_NOT_ALLOWED` | 403 | A check-in or transfer dated before today without `stay.backdate` (owner, admin) |
| `ADJUSTMENT_EXCEEDS_TOTAL`, `HAS_ADJUSTMENTS`, `HAS_PAYMENTS` | 409 | Billing: an adjustment that would take an invoice's adjusted total below 0; a void of an invoice that has live adjustments or (from feature 6) payments |
| `SELF_APPROVAL_NOT_ALLOWED` | 403 | A correction's requester approving their own (billing; settlement uses it too) |
| `PLAN_LIMIT_*` | 403 | Entitlement quota reached |
| `PLAN_BELOW_USAGE` | 409 | A platform plan change below the organisation's current usage |
| `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE` | 400 | Upload type outside PDF/JPEG/PNG/WebP, or over `MAX_UPLOAD_BYTES` (residents) |
| `UPLOAD_MISSING`, `NO_CONTACT` | 409 | The uploaded object isn't in storage; a resident has no email to invite |
| `UPLOAD_MISMATCH` | 422 | The file's first bytes don't match its declared type |
| `ASSIGNEE_NOT_ELIGIBLE`, `RESIDENT_NO_PROPERTY`, `TOO_MANY_PHOTOS` | 409 | The assignee is revoked, not maintenance/warden (task: not owner/admin/warden/maintenance) or not in scope of the property; a resident's profile has no preferred property; a ticket already has `TICKET_MAX_PHOTOS` photos (maintenance) |
| `AUDIENCE_EMPTY`, `AUDIENCE_TOO_LARGE`, `CANNOT_DISABLE_ESSENTIAL` | 409 | Communications: nobody matches the chosen properties and roles; more than `ANNOUNCEMENT_MAX_RECIPIENTS` recipients; turning off a notification that is essential |
| `RATE_LIMITED` | 429 | Auth throttles; `Retry-After` set; also more than `ANNOUNCEMENTS_PER_DAY` new announcements in an organisation in 24 hours |
| `NOTHING_DUE`, `ALREADY_REVERSED`, `ALREADY_MATCHED`, `SETTLEMENT_AMOUNT_MISMATCH` **[added]**, `TOO_MANY_CLAIMS` **[added]** | 409 | Payments: nothing due on the selection; a payment already reversed; a settlement or payment already matched; a settlement whose gross differs from the payment; more than `PAYMENT_CLAIMS_MAX_PENDING` claims waiting |
| `PROVIDER_UNAVAILABLE` | 503 | The payment provider could not be reached (the offline path is still available) |
| `TOO_MANY_ROWS` | 409 | An organisation export above `ORG_EXPORT_MAX_ROWS` rows: nothing is stored, "Contact support" (subscriptions part 2) |
| `MFA_REQUIRED` | 403 | Owner/admin (non-demo) or platform role without TOTP: pages redirect to `/account/security/setup`, actions and routes get this code; also turning TOTP off while the role requires it |
| `INTERNAL` | 500 | Unexpected; generic message, logged with the request id, never a stack trace |

Pages: `FORBIDDEN` renders the 403 page inside the management shell (`forbidden()`, identity-and-access-09);
`NOT_FOUND` the 404 page; a bad search parameter (`VALIDATION_FAILED`) an inline error state.

UI rules (N13): field errors appear inline next to their field; the form keeps its input; the
submit button is disabled while pending, so there is no double submit; conflict errors explain
what happened and what to do ("This bed was just assigned to someone else. Pick another bed.").

**Checkout and settlement error codes (409):** `NOTICE_EXISTS`, `NOTICE_REQUIRED`, `EXIT_NOT_CONFIRMED`, `DEDUCTIONS_EXCEED_DEPOSIT`, `SETTLEMENT_CHANGED`, `REFUND_EXCEEDS_BALANCE`, `ALREADY_REFUNDED`, `NOT_APPROVED`, `TOO_MANY_FILES` (checkout-and-settlement).
