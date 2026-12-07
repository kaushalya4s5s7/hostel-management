---
type: spec
feature: communications
status: approved
owner: human
approved_on: 2026-12-07
plan: docs/plans/communications/
adrs: [ADR-005, ADR-008, ADR-010, ADR-013, ADR-017, ADR-021]
requirements: [F13.1, F13.2, F13.3, N2, N4, N5, N6, N7, N13]
---

# Spec: Communications (part 1)

## Problem and why now
Hostels lose messages. The warden posts "water off 10–2 tomorrow" in a WhatsApp group that half
the residents muted. Nobody can say who was told, and a resident who changed their number never
got it. The office emails the staff by hand and can't tell whether a mail bounced. PRD FR-13
asks for announcements targeted by property and role, in-app and email notices with delivery
status, and consent and preference handling. It also asks for retry deduplication, no
confidential data in previews, and a visible delivery failure.

Every module whose people this feature talks to now exists:
- staff memberships with property scopes (feature 1);
- residents with portal accounts (feature 3);
- stays (feature 4);
- tickets (feature 8).

The maintenance spec also left one item to this feature: in-app notices for routine ticket
changes (maintenance spec, Scope "Out").

It is fixed when:
- a warden posts one announcement to the residents and staff of their hostel, and each of them
  finds it, unread, in their inbox;
- the warden sees how many people got it, how many have read it, which emails failed and why,
  and can retry the failures;
- a resident turns announcement emails off and stops getting them, but still gets urgent ones;
- a resident sees "Your complaint was assigned" without anyone phoning them.

Words (GLOSSARY): an **announcement** is the message staff publish. A **notification** is one
user's in-app copy, and the **inbox** is a user's list of notifications. An **email delivery**
is one email to one user, with its status. A **notification preference** is a user's choice per
kind and channel. Never "notice" (that is checkout), "broadcast", "alert" or "message".

## Scope
### Part 1 (this spec)
- **In:**
  - announcements by property and role (F13.1): audience preview, publish, list and detail;
  - in-app notifications: the staff inbox in the management app, the resident inbox in the
    portal, read and unread, an unread count in both shells;
  - the email channel through the existing mail module (SES, or capture in development, test
    and the demo): one delivery row per recipient, sent in small batches;
  - the delivery log: per announcement, in-app delivered and read counts, email counts by
    status, and every failure with its reason and a retry;
  - notification preferences and consent: which kind and channel pairs are essential (no
    opt-out) and which are optional;
  - in-app notifications for ticket changes (assigned, resolved, closed, reopened), which the
    maintenance spec deferred here;
  - limits, audit, tenant isolation, the permission matrix rows, demo data.
- **Out (explicitly):**
  - WhatsApp and SMS (doc 01 §1.4, TD10). The channel list is data, so they can be added later.
  - Push notifications. There is no push channel, so "previews" means inbox rows and email
    subjects.
  - Editing, withdrawing or deleting an announcement (see Decisions).
  - Attachments, rich text, links rendered as HTML, and replies or threads on announcements.
  - Moving the existing system mail onto the delivery log: verification and reset codes,
    invitations and emergency ticket alerts stay on `sendMail()` as they are.
  - Email for ticket changes (in-app only in part 1).

### Deferred to part 2 (after `billing` delivers the outbox and job runner)
- **Scheduled dues reminders** (F13.2, F13 AC "exactly one scheduled reminder per intended
  event"):
  - 3 days before the due date, on the due date, and 3 days after (doc 01 §1.4, confirmed in
    grilling Q5);
  - each sent once, through the outbox, with a dedup key per invoice and offset;
  - stopped once the invoice is paid.
- **Outbox dispatch of email deliveries:** a job drains `queued` rows with the same claim
  function as part 1, so no request has to. It also retries failures automatically with
  backoff, up to `MAIL_MAX_ATTEMPTS`. Closes KD90.
- **Scheduled announcements:** `publishAt` in the future.
- **Bounces:** SES bounce and complaint events (SNS) mark a delivery `bounced` (TD7).
- **Optional:** emergency ticket mail (KD70) and invitations onto the outbox.

Part 1's tables already accept part 2's values, so part 2 needs no change to the delivery log's
schema:
- `email_deliveries` has `source_type` = `invoice` and kind = `dues_reminder`;
- `notifications` has kind = `dues_reminder`.

## Behaviour (what, not how)

### Permissions (doc 03 §3.5 delta)
- `announcement.publish` exists (write; owner, admin, warden) and is unchanged.
- One **read** permission is added, so a read-only organisation (F17.3) still sees its
  announcements and their delivery log.

| Permission | owner | admin | warden | accountant | maintenance | resident |
|---|---|---|---|---|---|---|
| `announcement.publish` (exists, write) | ● | ● | ● | — | — | — |
| `announcement.view` **(new, read)**: announcements and their delivery log | ● | ● | ● | — | — | — |

- **Inbox and preferences are "self":** every member, any role, uses their own inbox and
  preferences in each organisation they belong to. They sit outside the matrix, like
  `switchActiveRole`. A read-only subscription doesn't block them, because they change only the
  user's own per-user state, never organisation data.
- **Support operators:** under a grant they don't get `announcement.view` (it is not added to
  `SUPPORT_VIEW_PERMISSIONS`). They have no membership, so they have no inbox either.
- **Accountant, maintenance, resident:**
  - they receive announcements when an announcement targets their role;
  - they have no Announcements section (pages 404);
  - the publish, send and retry actions give `FORBIDDEN`.

### F13.1: publishing an announcement
`/o/[orgSlug]/announcements/new`, for publishers.

**Fields:**
- properties: one or more, each in the publisher's property scope;
- roles: one or more of owner, admin, warden, accountant, maintenance, resident;
- title: 1–120 characters, plain text;
- body: 1–5,000 characters, plain text. Line breaks are kept and nothing is rendered as HTML.
- urgent: on or off (default off), see "Consent".

**Audience** (who receives it; resolved inside the publish transaction) **[added]**:
- **Staff:** every **active** membership whose role is in `roles` and whose property scope
  covers at least one of the chosen properties (`all_properties`, or a scope row for one of
  them).
- **Residents** (when `resident` is in `roles`):
  - every resident record with a portal account: `user_id` set and an active `resident`
    membership;
  - with status `prospect`, `active` or `notice`. `checked_out` is excluded (post-checkout
    access is restricted, F15.2);
  - whose **property** is one of the chosen properties. A resident's property is that of their
    active stay (`kind = 'stay'`, `status = 'active'`), else their preferred property (the
    residents spec's rule: "once feature 4 exists, the property of their active stay takes
    precedence").
  - A resident without a portal account receives nothing, because there is no inbox and no
    address the product may use without consent. The audience preview counts such residents
    separately ("12 residents have no portal account yet").
- **Distinct users:** a user who matches through several memberships gets one notification.
  The publisher is included when they match.

**Scope and validation:**
- A property outside the publisher's scope, or of another organisation → `NOT_FOUND`, and
  nothing is written.
- An archived property can't be chosen (`VALIDATION_FAILED` on `propertyIds`).

**Before publishing:**
- The form shows a live **audience preview** (`previewAudience`): staff count, resident count,
  residents without a portal account, and how many will also get an email.
- A confirm dialog repeats the total ("Send to 214 people?").

**Publishing** (`publishAnnouncement` ✱, one transaction):
- the announcement row with its properties, roles, counts and publisher;
- one `notifications` row per recipient (kind `announcement`, or `announcement_urgent` when
  urgent), with dedup key `announcement:<id>`, written by one set-based insert;
- one `email_deliveries` row per recipient: `queued`, or `skipped` (`OPTED_OUT`) when the
  recipient's preference says no (part-1 ticket 02 onward);
- one audit row `announcement.published`.

Nothing is sent inside the transaction or inside the publish request.

**Retry:** `publishAnnouncement` carries an `idempotencyKey` (UUID, ADR-008). A retry with the
same key returns the first announcement and writes no second row, notification, delivery or
audit row.

**Refusals:**
- empty audience → `AUDIENCE_EMPTY` (409, "Nobody matches these properties and roles yet.");
- more than `ANNOUNCEMENT_MAX_RECIPIENTS` (20,000) recipients → `AUDIENCE_TOO_LARGE` (409,
  "Choose fewer properties or roles.");
- more than `ANNOUNCEMENTS_PER_DAY` (20) announcements in the organisation in the last 24 hours
  → `RATE_LIMITED` (429), counted in the database. The idempotent retry of an announcement that
  already exists is never counted.

**Immutable:** a published announcement is never edited or deleted. The database refuses
`UPDATE` and `DELETE` for `app_rw` on `announcements` and its property rows. Its recipient
counts are written once at publish; the delivery log's email counts are computed from the
delivery rows, never stored on the announcement.

### F13.1: the announcements list and detail (`announcement.view`)
**List:** `/o/[orgSlug]/announcements`, newest first, 20 per page (A5).
- Each row: title, properties, roles, urgent label, published at, publisher, recipients, read
  count, email failures.
- A scoped viewer sees an announcement only when **all** its properties are in their scope.
  Otherwise it is absent from the list and its detail is `NOT_FOUND`, because the delivery log
  would show recipients outside the viewer's scope.

**Detail:** `/o/[orgSlug]/announcements/[id]`:
- the body, audience (properties, roles), urgent label, publisher and time;
- **In-app:** recipients and how many have read it;
- **Email:** counts by status: queued, sending, sent, failed, skipped (opted out);
- **Failures:** a paged table with the masked address (`r•••@example.com`), the reason (a
  plain-language label for the error code), the attempts and the last attempt time.

  No full address, no provider message and no recipient name is shown: masked is enough to
  recognise one's own resident, and the warden can open the resident's page for contact details
  through `resident.view`.
- **Actions** (publishers, `announcement.publish`): "Send queued emails" (with progress) and
  "Retry failed emails".

### F13.2: the in-app channel and the inbox (self)
**Where:**
- **Staff:** "Inbox" in the management shell (every role), `/o/[orgSlug]/inbox`.
- **Residents:** "Inbox" in the portal's bottom navigation, `/portal/inbox`.
- Both show the user's notifications **in that organisation**, newest first, 20 per page, with
  an "Unread only" filter.

**Each row:**
- title, kind label ("Announcement", "Urgent", "Complaint"), time, and an unread mark (text
  "Unread" plus weight, never colour alone);
- opening it shows the full text (an announcement's body comes from the announcement; the
  notification row doesn't copy it) and marks it read;
- a link, when the notification has one, goes to an in-app path only (for example the
  complaint's page).

**Unread count:** in the shell next to "Inbox", shown as "99+" above 99. It is a live, indexed
count per page view (doc 04 §4.3 `notifications(org_id, user_id, read_at, created_at DESC)`).

**`markNotificationsRead`** (self): `ids[]` (1–100) or `all: true`.
- Only the caller's own notifications in this organisation are affected.
- An id that isn't theirs, or is in another organisation → `NOT_FOUND`, and nothing changes.
- Marking an already-read notification read again is a no-op that keeps the first `read_at`.

**Read state is not audited** (see Decisions): it is the user's own reading position, like a
session's last-seen time.

### F13.2: the email channel and delivery status
**Queueing:**
- At publish, one `email_deliveries` row is written per recipient in the same transaction:
  - `queued`, or `skipped` with reason `OPTED_OUT`;
  - the recipient's user id and a **masked** address. The full address is looked up from the
    user record when the email is sent, so it is never copied into the log.
- The dedup key is `announcement:<id>:<userId>:email`, unique per organisation.

**Sending happens in small batches, never during publish** (see Decisions, "Large audiences"):
- `sendAnnouncementEmails(announcementId)` (`announcement.publish`) claims up to
  `ANNOUNCEMENT_EMAIL_BATCH` (30) rows:
  - rows that are `queued`, or `sending` with an expired lease;
  - claimed with `FOR UPDATE SKIP LOCKED`, which sets `sending`, `attempts + 1` and a lease
    `locked_until` = now + 60 s.
- It then commits and sends them paced at `MAIL_MAX_PER_SECOND` (10/s, doc 02 §2.7).
- It marks each row `sent` (with the provider message id; `captured` for the capture backend)
  or `failed` (with an error code), and returns `{ sent, failed, remaining }`.
- Each request sends at most one batch, so it takes about 3 s.
- **Re-checks at send time:** a recipient who opted out since the publish is marked `skipped`
  (`OPTED_OUT`), not sent. One whose membership was revoked meanwhile is `skipped` (`REVOKED`).
- **The detail page drives the batches:**
  - Right after publishing, the form opens the detail page, which calls
    `sendAnnouncementEmails` again and again while `remaining > 0`, showing "Sending emails:
    120 of 214".
  - Leaving the page stops it. The rest stay `queued`, and "Send queued emails" resumes.
  - In part 2 the outbox drains `queued` rows on its own.
- **Concurrency:** two tabs or a double click claim disjoint rows, so a delivery is never sent
  twice by two requests.
  - A crash after SES accepted an email but before the row says `sent` can lead to a second
    send once the lease expires (at least once; KD90).
- **Errors:** `sendMail` never throws. Part 1 extends the mail module so a send reports the
  provider message id or an error code:
  - `MAIL_REJECTED` (the provider refused it);
  - `MAIL_UNAVAILABLE` (network or throttling);
  - `NO_ADDRESS`.

  The code is stored, never the provider's message (it can quote the address). The log line is
  `mail.send_failed` with kind and organisation only.
- **Retry:** `retryFailedEmails(announcementId)` (`announcement.publish`) re-queues `failed`
  rows with `attempts < MAIL_MAX_ATTEMPTS` (5, doc 05 §5.6) and writes one audit row
  `announcement.emails_retried` with the count. Rows at the limit stay `failed` and are labelled
  "Gave up after 5 attempts".
- **Email content:**
  - subject: "<organisation>: <title>" ("Urgent: " prefixed for urgent ones);
  - the body as plain text and escaped HTML;
  - the organisation name, a link to the inbox (`/o/<slug>/inbox` for staff,
    `/portal/inbox` for residents) and a footer on how to change email preferences (not for
    urgent ones, which say why they can't be turned off).
  - It never contains another recipient's address (one email per recipient) or any token.
- **Demo:** demo-organisation mail is always captured, never sent to SES (ADR-021). Deliveries
  are marked `sent` with provider id `captured`.

### F13.3: consent and preferences (self)
**Catalogue** (in code, `src/lib/notifications.ts`). A kind and channel pair is either
**essential** (always on, can't be turned off) or **optional** (on by default, user can turn it
off) **[added]**:

| Kind | In-app | Email |
|---|---|---|
| `announcement` | essential | optional, default **on** |
| `announcement_urgent` | essential | essential |
| `ticket_update` | essential | not offered in part 1 |
| `dues_reminder` (part 2) | essential (decided in part 2) | decided in part 2 |

- **In-app is always essential:** the inbox is the record of what the organisation told the
  person.
- **Urgent email can't be turned off:** urgent is for safety and service disruption (water,
  power, security). The form says so and the confirm dialog repeats "Sends email to everyone,
  even those who turned announcement emails off".
- **Outside the catalogue:** system mail is not governed by preferences, because the account and
  safety need it: verification and reset codes, invitations and emergency ticket alerts.

**Pages:**
- staff: `/o/[orgSlug]/inbox/preferences`;
- residents: `/portal/inbox/preferences`, also linked from Profile.
- Each shows every catalogue row with its channels. Essential ones show as on and disabled,
  with the reason ("Required: urgent safety and service messages").

**`setNotificationPreference(kind, channel, enabled)`** (self, per organisation):
- stores the choice for the user in **this** organisation only;
- writes one audit row `notification.preference_changed` with before and after (the record of
  consent);
- an essential pair → `CANNOT_DISABLE_ESSENTIAL` (409), and nothing changes;
- an unknown kind or channel, or a channel not offered → `VALIDATION_FAILED`;
- setting the current value again is a no-op without an audit row.

**When preferences take effect:** at publish (the delivery is `skipped`) and again at send time.

**No confidential data in previews (F13.3):**
- notification titles and email subjects never carry personal data: no phone, email, ID,
  amount, ticket description or note;
- ticket notifications use fixed sentences;
- the announcement form warns "Everyone in the audience can read this. Don't include personal
  details."

### Ticket notifications (maintenance hook, in-app only) **[added]**
In the same transaction as the ticket event, a `ticket_update` notification is written. Its
dedup key is `ticket:<ticketId>:event:<eventId>`, so a retried transition that writes no new
event writes no notification.

| Event | Recipient | Title |
|---|---|---|
| assigned (incl. reassign) | the new assignee | "A complaint was assigned to you" |
| assigned (incl. reassign) | the linked resident, if they have a portal account | "Your complaint was assigned" |
| resolved | the linked resident | "Your complaint was resolved" |
| closed by staff | the linked resident | "Your complaint was closed" |
| reopened by the resident | the assignee | "A complaint you worked on was reopened" |

- Each links to the ticket's page: the staff detail for staff, `/portal/complaints/<id>` for
  the resident.
- No notification goes to the person who made the change.
- Creating a ticket, emergency routing (already by email, A74), tasks and photos notify no one
  in part 1.

### Audit
Every audited write writes one row in its transaction (invariant 6). New entries in
`AUDIT_ACTIONS`:
- `announcement.published`: after = property ids, roles, urgent, recipient counts (staff,
  residents), emails queued and skipped. Never the title or body.
- `announcement.emails_retried`: after = how many rows were re-queued.
- `notification.preference_changed`: before and after = `{kind, channel, enabled}`.

Not audited (see Decisions):
- delivery-status updates by a send batch: outbox bookkeeping, recorded in the delivery log
  itself;
- read state;
- ticket notifications: the ticket event is already audited.

## Acceptance criteria
- AC1: (F13.1 publish) An admin publishes an announcement to P1 for roles `[warden, resident]`.
  Then, in one transaction:
  - the announcement exists;
  - each matching user has exactly one unread `announcement` notification with dedup key
    `announcement:<id>`;
  - one `announcement.published` audit row holds the property ids, roles and counts but not the
    title or body;
  - the result returns the recipient count.

  Refusals and retries:
  - an empty title, a body over 5,000 characters, an empty or unknown role, an empty property
    list, or an archived property → `VALIDATION_FAILED` with field errors;
  - a second call with the same `idempotencyKey` returns the same announcement id, and the
    counts of announcements, notifications, deliveries and audit rows are unchanged.
- AC2: (F13.1 audience resolution) A fixture with P1 and P2 holds:
  - wardens scoped to P1, to P2 and to all properties;
  - an accountant scoped to all properties;
  - maintenance on P1;
  - a revoked warden on P1;
  - residents: A (active stay in P1); B (no stay, preferred P1); C (active stay in P2,
    preferred P1); D (`checked_out`, P1); E (P1 without a portal account); F (P1 and also an
    active warden on P1).

  Publishing to P1 for `[warden, resident]` reaches exactly:
  - the P1 warden, the all-properties warden and F;
  - residents A and B.

  F gets one notification, and C, D, E, the revoked warden, the P2 warden, the accountant and
  the maintenance member get none. `previewAudience` for the same input returns the same counts
  and reports E as without a portal account.
- AC3: (F13.1 publisher and viewer scope) Refusals:
  - a warden scoped to P1 publishing to `[P1, P2]` → `NOT_FOUND`;
  - another organisation's property id → `NOT_FOUND`;
  - in both cases no row of any kind is written.

  Viewing: the P1 warden's list shows the announcements whose properties are all in P1, and an
  announcement to `[P1, P2]` is absent from it. Its detail, send and retry → `NOT_FOUND`.
- AC4: (limits) Refusals, each writing nothing:
  - an audience that matches nobody → `AUDIENCE_EMPTY`;
  - with `ANNOUNCEMENT_MAX_RECIPIENTS` set to 5 (limits passed in deps), a 6-recipient audience
    → `AUDIENCE_TOO_LARGE`;
  - with `ANNOUNCEMENTS_PER_DAY` = 2, the third new announcement within 24 hours (fake Clock) →
    `RATE_LIMITED`. It succeeds again 24 hours after the first, and the idempotent retry of the
    second is never refused.

  A 2,000-recipient publish completes in one transaction, calls no mailer during the action,
  and finishes in under 2 s on the test database.
- AC5: (F13.2 inbox, read/unread) A recipient's inbox (staff `/o/<slug>/inbox`, resident
  `/portal/inbox`, same service):
  - lists their notifications in this organisation newest first, 20 per page;
  - "Unread only" narrows the list;
  - the unread count matches.

  `markNotificationsRead`:
  - with their ids marks those read;
  - with `all: true` marks all of theirs in this organisation and none in their other
    organisation;
  - repeating either changes nothing and keeps the first `read_at`;
  - an id of another user or organisation → `NOT_FOUND` with nothing changed;
  - more than 100 ids → `VALIDATION_FAILED`.

  In a `read_only` organisation the inbox, the count and marking read all still work.
- AC6: (F13.2 email queued in the transaction) Publishing writes, in the same transaction, one
  `email_deliveries` row per recipient:
  - `queued` with a masked address and no full address, or `skipped`/`OPTED_OUT` for a
    recipient whose announcement email is off;
  - with dedup key `announcement:<id>:<userId>:email`.

  A publish that fails after the inserts (forced error in the transaction) leaves no
  announcement, notification or delivery, and no mail is captured. No mail is sent by the
  publish action itself.
- AC7: (F13.2 sending in batches) With 70 queued deliveries and `ANNOUNCEMENT_EMAIL_BATCH` = 30:
  - three calls of `sendAnnouncementEmails` send 30, 30 and 10, return `remaining` 40, 10 and 0,
    and mark each row `sent` with a provider message id (`captured` in tests);
  - a fourth call sends nothing.

  Two concurrent calls send each delivery exactly once in total. A `sending` row whose lease has
  expired (fake Clock) is claimed again; one inside its lease is not.

  Each captured email:
  - goes to one recipient;
  - has the subject "<organisation>: <title>";
  - contains the body and an inbox link, and no other recipient's address.

  Demo-organisation deliveries are captured even with `MAIL_BACKEND=ses` (fake SES client never
  called).
- AC8: (F13 AC "delivery failure visible") With a mailer that throws for one recipient:
  - that delivery is `failed` with `MAIL_UNAVAILABLE` or `MAIL_REJECTED` and `attempts` 1, and
    the others are `sent`;
  - the detail page's counts show 1 failed, and its failure table shows the masked address,
    the reason label, the attempts and the time;
  - no log line or audit row contains the address or the provider's error message.

  `retryFailedEmails`:
  - re-queues it and writes one `announcement.emails_retried` audit row;
  - the next send marks it `sent`.

  A delivery at `MAIL_MAX_ATTEMPTS` failed attempts is not re-queued and is labelled "Gave up".
- AC9: (F13.3 consent and preferences) Announcement email is on by default.
  `setNotificationPreference(announcement, email, false)`:
  - stores it and writes one `notification.preference_changed` audit row (before on, after off);
  - the next announcement's delivery for that user is `skipped`/`OPTED_OUT`, while their in-app
    notification is still written;
  - a delivery queued before the change is `skipped` at send time.

  Refusals:
  - turning off in-app for any kind, or email for `announcement_urgent` →
    `CANNOT_DISABLE_ESSENTIAL`, with nothing stored and no audit row;
  - an unknown kind or channel → `VALIDATION_FAILED`.

  An urgent announcement queues email for the opted-out user. The preference in organisation A
  doesn't change deliveries in organisation B. Setting the same value twice writes one audit row.
  In a `read_only` organisation preferences can still be changed.
- AC10: (ticket notifications) Each event writes one `ticket_update` notification in the same
  transaction:
  - assigning a ticket notifies the assignee and the linked resident who has a portal account;
  - resolving notifies the resident;
  - a staff close notifies the resident;
  - a resident reopen notifies the assignee;
  - the actor is never notified;
  - a reassign notifies the new assignee.

  A retried transition that adds no event adds no notification. A transition refused with
  `INVALID_TRANSITION` writes none. Titles are the fixed sentences: no ticket title, description,
  note or contact data. The links open the ticket for that user, and another user's ticket stays
  `NOT_FOUND`.
- AC11: (permissions, read-only) `announcement.view` exists in `permissions.ts` and doc 03 §3.5
  with the grants above, classified `read` in `PERMISSION_KIND`. `authorize.test.ts` still
  matches the doc cell by cell.
  - Accountant, maintenance and resident: `/o/<slug>/announcements` pages → 404, and
    `publishAnnouncement`, `previewAudience`, `sendAnnouncementEmails` and `retryFailedEmails` →
    `FORBIDDEN`.
  - Every role has its inbox and preferences.
  - In a `read_only` organisation, list, detail and delivery log work, and publish, send and
    retry → `ORG_READ_ONLY`.
  - A support operator under a grant → `FORBIDDEN` on announcement reads.
- AC12: (isolation, audit, immutability) Isolation:
  - every new server action and read, called with another organisation's announcement,
    notification, property or user ids → `NOT_FOUND`, and nothing changes;
  - `announcements`, `announcement_properties`, `notifications`, `email_deliveries` and
    `notification_preferences` have RLS enabled and forced with `tenant_isolation`.

  As `app_rw`:
  - `DELETE` on any of the five tables fails (preferences are only upserted);
  - `UPDATE` of an announcement's title, body, properties or roles fails;
  - `UPDATE` of a notification column other than `read_at` fails.

  Every audited write writes exactly one row with the documented action, and
  `tests/db/isolation-and-audit.test.ts` lists every new action and audit case.
- AC13: (demo) After `pnpm db:seed-demo` the demo organisation has:
  - three announcements: one to residents, one urgent to everyone, one to staff;
  - notifications for the demo accounts, some read and some unread;
  - email deliveries in `sent`, `skipped` and one `failed` (`MAIL_REJECTED`), visible in the
    log;
  - the demo resident's announcement email turned off.

  The demo resident's `/portal/inbox` and the demo warden's inbox show unread items. Seeding
  twice changes nothing.

## Edge cases and failure modes
- **Double submit or network retry:**
  - publish: idempotency key, `UNIQUE(org_id, idempotency_key)`;
  - notifications: `UNIQUE(org_id, user_id, dedup_key)`;
  - deliveries: `UNIQUE(org_id, dedup_key)`;
  - send: the SKIP LOCKED claim;
  - retry: re-queues only `failed` rows;
  - mark read: idempotent.
- **Rollback:** nothing external happens inside the transaction. A rolled-back publish leaves
  nothing to send (invariant 9).
- **Mail outage:** each delivery fails with a code and stays retryable. Publish and in-app never
  depend on mail.
- **Crash mid-batch:** rows stay `sending` until their lease expires, then any send call takes
  them again. The cost is a possible duplicate (KD90).
- **Large audiences:** see Decisions. In-app delivery is one insert inside the transaction, and
  email is sent in batches of 30, never in the publish request.
- **Membership or resident changes after publish:**
  - a revoked user keeps their notification (they can't sign in), and their email is `skipped`
    (`REVOKED`);
  - a resident who moves property keeps earlier announcements;
  - new members never receive earlier announcements (no backfill).
- **A user in several organisations:** separate inboxes, counts and preferences per
  organisation. The portal shows the resident's organisation only, as today.
- **A user who is both staff and resident in one organisation:** one notification. The same
  inbox is shown in `/o/<slug>/inbox` and `/portal/inbox`.
- **Archived property:** can't be targeted. Announcements already sent to it stay readable.
- **Read-only organisation:** no new announcements, and queued emails stay queued (send is a
  write) until the plan is renewed. Inboxes keep working.
- **Big lists:** inbox and announcements are paged with indexed order. The failure table is
  paged.
- **Abuse:** `ANNOUNCEMENTS_PER_DAY` per organisation bounds the email a compromised publisher
  can send. Every announcement is audited with its publisher.

## Non-functional
- **Speed:**
  - p95 under 300 ms server time for the inbox, the unread count and the announcements list;
  - publish under 2 s at 2,000 recipients (AC4);
  - one send batch ≤ about 3 s (30 at 10/s).
- **Privacy (N6):**
  - no title, body, address or provider error message in logs;
  - audit rows carry ids and counts only, except the preference row's `{kind, channel,
    enabled}`;
  - the delivery log stores masked addresses only;
  - no confidential data in previews (F13.3).
- **Limits (env module, README config table, doc 09 §9.5, new):**

  | Key | Default | Meaning |
  |---|---|---|
  | `ANNOUNCEMENT_MAX_RECIPIENTS` | `20000` | Most recipients of one announcement (above the 17,000-resident largest organisation, doc 02 §2.7) |
  | `ANNOUNCEMENTS_PER_DAY` | `20` | New announcements per organisation per rolling 24 hours |
  | `ANNOUNCEMENT_EMAIL_BATCH` | `30` | Emails sent per send request (≈ 3 s at the rate below) |
  | `MAIL_MAX_PER_SECOND` | `10` | Pacing of delivery-log email, already in doc 09 §9.5 for feature 11 (doc 02 §2.7) |
  | `MAIL_MAX_ATTEMPTS` | `5` | Send attempts before a delivery is given up (doc 05 §5.6) |

  `PAGE_SIZE` and `MAX_PAGE_SIZE` are reused. Title 120 and body 5,000 characters are fixed in
  the schema (Zod), like the ticket limits.
- **UI (ADR-013, app-redesign design system):**
  - `PageHeader`, `StatTile` (delivery counts), `EmptyState` ("No announcements yet", "You're
    all caught up"), the shared table style, and the `src/components/ui` primitives (button,
    card, badge, dialog, input, label, toast);
  - no new dependency and no inline `style`;
  - unread, urgent and delivery status are text labels with an icon, never colour alone;
  - the portal inbox, the publish form and the inbox work at 320 px and by keyboard;
  - errors appear next to their fields, inputs are kept, and the submit is disabled while
    pending.

## Decisions
- **Interpretations (register in doc 01 §1.6 as A90–A97 in the last ticket):**
  - **A90:** "Target property/role" (FR-13, F13.1) = the audience rule above. Staff by role and
    scope overlap. Residents with a portal account, not checked out, by their active stay's
    property else their preferred property. Distinct users.
  - **A91:** "In-app/email/WhatsApp notices and delivery status" (F13.2) = in-app (essential)
    plus email (SES), with a per-recipient delivery row, plus in-app read counts. WhatsApp and
    SMS are out (doc 01 §1.4, TD10). "Delivery failure visible" (F13 AC) = the failure table
    with reason, attempts and retry.
  - **A92:** "Consent and preference handling" (F13.3) = the essential/optional catalogue.
    Announcement email is on by default with opt-out, every change is audited as the consent
    record, and urgent email and system mail can't be turned off.
  - **A93:** "Retry deduplication" (F13.3) = the publish idempotency key (ADR-008), unique dedup
    keys on notifications and deliveries (doc 04 §4.2.8), and the leased SKIP LOCKED claim.
  - **A94:** "No confidential data in previews" (F13.3) = no push channel exists. Titles and
    subjects carry no personal data, ticket notifications use fixed sentences, and the
    announcement form warns.
  - **A95:** Limits: `ANNOUNCEMENT_MAX_RECIPIENTS`, `ANNOUNCEMENTS_PER_DAY`, title 120, body
    5,000, plain text; announcements immutable (no edit or withdraw); read counts per
    announcement.
  - **A96:** In-app ticket notifications (the maintenance spec's deferral to this feature).
  - **A97:** Email sent by request in batches until the outbox (below, KD90).
- **Large audiences (the decision the task asked for), grounded in doc 02 §2.7, doc 05 §5.6 and
  ADR-010:**
  - **Sending inside the request is ruled out:**
    - Mail is paced at 10/s (doc 02 §2.7), so even a 300-bed pilot property is a 30 s send.
    - A 17,000-resident wave takes about 20 minutes.
    - Requests end at 60 s, and doc 05 §5.6 rejects doing it inside the request.
  - **`after()` is ruled out too:** fire-and-forget is rejected in doc 05 §5.6 ("lost on crash;
    Amplify doesn't document `after()` support"), and Next's own docs call `after` best-effort
    and point emails to background jobs.
  - **So:**
    1. in-app delivery, the primary channel (doc 02 §2.7), is one set-based insert in the
       publish transaction, bounded by `ANNOUNCEMENT_MAX_RECIPIENTS`;
    2. email is written as `queued` delivery rows in the same transaction. This is the outbox
       shape ADR-010 asks for: durable, rolled back with the business write, deduplicated;
    3. until the job runner exists, the publisher's detail page drains the queue in requests of
       `ANNOUNCEMENT_EMAIL_BATCH` (≈ 3 s each), claimed with a lease and `SKIP LOCKED` exactly
       as a job would be;
    4. part 2 adds an outbox job type that calls the same claim-and-send function, so no
       schema change is needed.
  - **The gap is KD90:** queued email waits until a publisher opens the page, and a crash
    between accept and mark can send twice.
- **No outbox yet:** the `billing` track builds `jobs` and the runner in its ticket 01. Part 1
  doesn't depend on it, and emergency mail (KD70) keeps its current path.
- **Not audited:** read state (per-user reading position, high frequency, no organisation data)
  and per-row delivery status (bookkeeping, already recorded in the delivery log). This
  narrows invariant 6 for these two, so the human is asked to confirm (question 3).
- **Immutable announcements:** like issued invoices, a correction is a new announcement. Edit
  and withdraw are TD91.
- **Delivery log vs doc 04:**
  - `email_deliveries` gains `source_type`/`source_id`, `user_id`, `attempts`, `locked_until`,
    `error_code`, `dedup_key`, and the statuses `sending` and `skipped`;
  - `announcements` keeps properties in `announcement_properties` (composite FKs) instead of a
    `property_ids[]` array, so a property can't point across organisations;
  - `notifications` gains `announcement_id`, and its `body` is null for announcements, so a
    20,000-recipient announcement doesn't copy the body 20,000 times.

  The doc 04 §4.2.8 rows are updated in the last ticket.
- **Doc 03 deltas (last ticket):**
  - the `announcement.view` row;
  - `publishAnnouncement` ✱ without `publishAt` (part 2), with `urgent` and `idempotencyKey`;
  - new actions `previewAudience`, `sendAnnouncementEmails`, `retryFailedEmails`;
  - `markNotificationsRead` takes `ids[]` or `all`;
  - error codes `AUDIENCE_EMPTY` (409), `AUDIENCE_TOO_LARGE` (409),
    `CANNOT_DISABLE_ESSENTIAL` (409); `RATE_LIMITED` reused.
- **Reserved slots:** migrations 0039–0044; debt TD90–TD99 / KD90–KD99; register A90–A99. No
  new ADR: this applies ADR-010's outbox rule with a request-driven drain until the runner
  exists. If the human wants to wait for billing's outbox instead, ticket 02 becomes "enqueue
  only", and the drain arrives with part 2.
- **Debt rows (in the last ticket):**
  - **KD90:** announcement email is drained by publisher requests, not the outbox. Queued email
    waits for the page, and a crash between SES accept and `sent` can resend after the lease.
    Fix: part 2 outbox job.
  - **TD90:** the unread count is a live count per page view. Trigger: inbox p95 over 300 ms.
    Fix: a counter or a cache.
  - **TD91:** no edit or withdraw of announcements. Trigger: an operator asks to withdraw a
    mistaken announcement.
  - **TD92:** `bounced` status reserved, not set (needs SES events via SNS, TD7).
