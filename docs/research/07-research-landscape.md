# 7. Research Landscape: approaches, where they fail, what we chose

For each hard problem in the hostel SaaS: the known approaches, how each one fails, and our position, tested against the proposed ADRs in `docs/decisions/08-decisions.md` (sources checked 2026-12-06).

## 7.1 Preventing double allocation of a bed (F3, N2, ADR-007)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| App-level check ("is the bed free?" then insert) | Most CRUD apps by default | `SELECT` for overlapping stays, then `INSERT` if none are found |
| `SELECT … FOR UPDATE` on the bed row | Classic OLTP booking code | Lock the parent `beds` row, re-check, insert; concurrent writers queue on the lock [3] |
| Optimistic versioning | ORMs (version column), REST `If-Match` | Bump `beds.version` on each change; a writer whose version is stale retries |
| Advisory locks | Postgres apps that need app-defined mutexes | `pg_advisory_xact_lock(hash(bed_id))` around check-and-insert [3] |
| Exclusion constraint on a range (`btree_gist`) | Postgres docs' own room-reservation example [1][2] | `EXCLUDE USING gist (bed_id WITH =, period WITH &&)`; the database rejects any overlapping row |
| Serializable isolation | Teams that want the DB to detect all anomalies | Run the check-and-insert at `SERIALIZABLE`; retry on serialization failure [4] |
| Deliberate overbooking | Hotels, airlines | Sell beyond capacity based on no-show history; "walk" the extra guest to another property [5] |

### Where each fails
- **App-level check:** two transactions under READ COMMITTED both see "free" and both insert. This is the race the PRD KPI ("zero double allocations") exists to prevent [4].
- **FOR UPDATE:** correct only if *every* code path (allocation, transfer, import, admin fix, a future script) remembers to take the lock first. The rule lives in code, not in data. A forgotten lock fails silently.
- **Optimistic versioning:** same weakness (the version bump is a convention), and a hot bed during admission week causes retry storms.
- **Advisory locks:** keyed on an app-computed hash, held per session or per transaction. Easy to leak with pooled connections, invisible to anyone reading the schema, and still a convention.
- **Exclusion constraint:** the predicate in `WHERE` must be immutable, so "hold is active while `expires_at > now()`" cannot be part of it. Expired holds keep blocking until something flips their status. Errors arrive as SQLSTATE `23P01`, which has to be mapped to a clear user message. It covers only overlap, not rules like gender or capacity per room.
- **Serializable:** correct, but every writer must handle retries, and an unrelated read pattern can raise false-positive aborts. Hard to reason about across a whole app.
- **Overbooking:** suits short-stay hospitality, where no-shows are statistically predictable [5]. For long-stay residents with deposits and agreements, a "walked" resident is a contract dispute. Not applicable.

### Our position
- **Agree with ADR-007:** use the exclusion constraint as the source of truth for "no overlapping active occupancy per bed". It holds for every writer, including imports and future scripts, and it is the Postgres docs' canonical example [1].
- Hold expiry stays lazy: the allocating transaction first marks stale holds for that bed `expired`, then inserts. The scheduled sweeper only tidies up. Add a test proving that an expired-but-unswept hold does not block a new allocation.
- Map `23P01` to a typed `BED_UNAVAILABLE` result. Room-level rules (gender, property) are checked in the service, inside the same transaction.
- Residual risk: two allocations to *different* beds for the *same resident* are not covered. Add a second exclusion constraint `(resident_id WITH =, period WITH &&)` for active stays (an addition to ADR-007).
- Upgrade path: none needed at N1 scale. GiST insert cost is negligible at 20k beds.

## 7.2 Ledger and money modelling (F7–F11, N8, ADR-006)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Mutable balance column | Many small PG/hostel tools (balance field on the resident) | `UPDATE residents SET balance = balance - x` |
| Single-entry append-only log | Simple billing systems | Insert signed rows; balance = sum of rows |
| Double-entry ledger | Modern Treasury [7], Square Books [8], Stripe Ledger [9] | Each transaction posts ≥ 2 entries to accounts that sum to zero; entries are immutable; balances are derived |
| Money as integer minor units | Stripe API amounts, most payment providers | `bigint` paise; formatting happens only at the edge |
| Money as decimal | Accounting ERPs | `numeric(12,2)` in DB, decimal library in code |
| Money as float | Accidental default in JS | IEEE-754 doubles |
| Money object + allocation | Fowler's Money pattern [6] | A value type of amount + currency, with `allocate()` that spreads remainders so parts sum to the whole |

### Where each fails
- **Mutable balance:** lost updates under concurrency, no history to answer "why is my balance ₹4,200?", and no way to show a resident an audit trail. Drift between the balance and the documents is undetectable.
- **Single-entry log:** history exists, but nothing forces a payment to *also* reduce a receivable, or a deposit to sit in a liability rather than in revenue. Invariants such as "deposit ≠ revenue" (F11.3) become report conventions.
- **Double-entry:** more rows, and engineers unfamiliar with debit/credit "normal balances" make sign errors [7]. Without a balanced-transaction check it degrades into single-entry with extra columns.
- **Float:** `0.1 + 0.2 ≠ 0.3`, and totals drift by a paisa. Unacceptable for receipts.
- **Decimal in JS:** needs a library everywhere, and rounding happens wherever someone calls `toFixed`. Fine in the DB, risky in app code.
- **Integer paise:** percentages (discounts, late fees, proration) produce fractions. Without one rounding point and remainder allocation [6], line totals and invoice totals disagree.

### Our position
- **Agree** with integer `bigint` paise, append-only entries, derived balances, and snapshots of issued documents (ADR-006).
- **Nuance, leaning away from ADR-006:** ADR-006 already gives each entry an `account` and a signed amount. Grouping entries under a `ledger_transaction` whose entries must sum to zero (a deferred constraint trigger, or a check at write time in the one ledger service) makes it double-entry at small extra cost. It turns "deposit liability separate from revenue" and "refund ≤ refundable" into checkable invariants instead of conventions [8][9]. We recommend doing this in Phase 1, not "later".
- Rounding: compute each line in paise with half-up rounding once, at line level. Spread any split (for example, a discount across lines) with Fowler-style allocation, so the parts sum exactly [6].
- Residual risk: "half up at line level" differs from GST-style invoice-level rounding. If tax invoicing enters scope, revisit.

## 7.3 Payment confirmation and webhook idempotency (F8, N2, N11, ADR-008, ADR-009)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Trust the client redirect | Naive integrations | Mark paid when the browser returns to `/success` |
| Server-verify the checkout signature | Razorpay standard checkout [11] | Server computes HMAC-SHA256 of `order_id|payment_id` with the key secret and compares it to `razorpay_signature` |
| Signed webhooks | Razorpay [10], Stripe [12] | Provider POSTs events signed with HMAC-SHA256 over the raw body (`X-Razorpay-Signature`, `Stripe-Signature` with timestamp) |
| API re-fetch / reconciliation | Razorpay go-live guidance [11], Stripe [12] | Fetch the order or payment from the provider API to confirm state; a periodic job compares records |
| Idempotency keys on requests | Stripe API [13][14], IETF draft [15] | Client sends `Idempotency-Key`; the server stores the key + request fingerprint + response and replays the response on retry |
| Event-id dedup table | Stripe and Razorpay docs [10][12] | Unique `(provider, event_id)`; a duplicate insert means "already processed" |

### Where each fails
- **Client redirect:** the user closes the tab after paying, or forges the success URL. Money is taken but not recorded, or recorded but never taken.
- **Checkout signature only:** proves authenticity but depends on the browser reaching our server. Lost on network drop.
- **Webhooks:** delivered more than once and *out of order*, per both Razorpay [10] and Stripe [12]. The signature fails if any framework middleware parses the body before verification [10][12]. Without a timestamp tolerance (Stripe signs `t`, default 5 min [12]), a captured request can be replayed. Razorpay's signature has no timestamp, so dedup by `x-razorpay-event-id` is the replay defence [10].
- **Idempotency keys:** a key reused with a different payload must be rejected (the draft recommends 422) or it silently returns the wrong result [15]. Keys need an expiry policy. The draft is still an Internet-Draft (-09, Nov 2026), not an RFC [15].
- **Dedup table alone:** handles duplicates, not ordering. A `payment.failed` arriving after `order.paid` must not undo the payment.

### Our position
- **Agree with ADR-008/009:** a verified webhook (or a verified API fetch) is the only path to "paid". Store events under unique `(provider, event_id)`. Verify against the raw body (`await req.text()` in the route handler before any parse). Compare HMACs in constant time.
- **Add:** model payment status as a monotonic state machine (`created → authorized → captured`, with `failed` only from non-terminal states). Out-of-order events then become no-ops, not regressions.
- **Add:** verify the checkout signature on return only for UX ("payment received, confirming…"), and run a reconciliation job that re-fetches orders stuck in `created` for more than 15 minutes [11].
- Staff payment forms: follow the IETF semantics. Store the key with a payload fingerprint and return 422 on mismatch [15][16].
- Stripe advises acknowledging quickly and processing asynchronously [12]. Our handler does one short transaction (insert event + apply), well within Amplify's 60 s, so we process synchronously. If p95 exceeds 2 s, enqueue instead.

## 7.4 Multi-tenant data isolation (N5, ADR-005)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Shared schema + `tenant_id` (pool) | Most B2B SaaS; Citus's recommended model [21] | Every table carries `org_id`; every query filters on it |
| Shared schema + row-level security | AWS guidance [19], Crunchy Data [20] | Policies like `org_id = current_setting('app.org_id')::uuid`; the DB filters every query [18] |
| Schema per tenant (bridge) | Some Rails/Django apps | One Postgres schema per org; `search_path` switched per request |
| Database per tenant (silo) | Regulated or enterprise tiers; AWS SaaS Lens "silo" [17] | Separate DB or cluster per org; shared control plane |
| Tenant-leading indexes | Pool-model apps at scale | Composite indexes and keys begin with `org_id` so per-tenant queries stay index-local [21] |

### Where each fails
- **App-filtered pool:** one missed `WHERE org_id = ?` leaks data across tenants. Raw SQL, reports, exports and jobs are the usual misses.
- **RLS:** superusers and roles with `BYPASSRLS` always bypass it, and so does the table *owner* unless `FORCE ROW LEVEL SECURITY` is set [18]. With pooled connections, a session variable set with `SET` (not `SET LOCAL` inside a transaction) leaks to the next request on that connection. Referential checks bypass policies and can create covert channels [18]. Planner cost rises if policies call functions per row.
- **Schema per tenant:** migrations run N times and can half-apply. Catalog bloat grows with thousands of orgs. Pooling suffers.
- **Database per tenant:** resource pooling is "tricky", and every schema change needs all-or-nothing rollout tooling [21]. Overkill for small PGs paying ₹159–₹2,699/month (PRD §3).
- **Indexes not led by `org_id`:** cross-tenant scans, and a noisy neighbour slows everyone [17].

### Our position
- **Agree with ADR-005** for Stage 0: pool model, `org_id` on every tenant table, one scoped data-access layer that takes `Ctx`, and generated cross-tenant negative tests.
- Indexes and unique keys lead with `org_id` (for example `(org_id, resident_id, cycle_period)`). Exclusion constraints can stay on `bed_id`, since bed ids are globally unique UUIDs.
- **Residual risk:** application-only isolation fails open. RLS is the right second wall. When it is added: the app role must **not** own the tables, use `FORCE ROW LEVEL SECURITY`, and set the tenant with `set_config('app.org_id', $1, true)` (transaction-local) [18][20]. Design the DB roles that way now, so adding RLS later needs no ownership migration.
- Upgrade path: bridge or silo only for an enterprise tier with contractual isolation [17].

## 7.5 Authorization models (N4, ADR-005, ADR-018)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| RBAC | Most admin panels | Role → permission matrix |
| ABAC | Policy engines (Cedar, OPA) | Decisions over subject, resource and context attributes (property, ownership, time) |
| ReBAC | Google Zanzibar [22] and its open-source descendants | Relationship tuples (`user is warden of property`) evaluated as a graph |
| Middleware-only gate | Common Next.js pattern | Check the session in middleware/`proxy.ts`, trust the routes behind it |

### Where each fails
- **RBAC alone:** cannot express "warden of property A only" or "resident sees own invoices". OWASP notes RBAC handles object-level and multi-tenant decisions poorly, and that ABAC/ReBAC "should typically be preferred" [23].
- **ABAC:** policies scatter unless there is one decision point. Harder to enumerate for tests.
- **ReBAC:** Zanzibar solves consistency at global scale with a dedicated service [22]. Far beyond a single-DB app's needs. The extra infrastructure adds failure modes.
- **Middleware-only:** Amplify's docs say explicitly not to use middleware as the only check, since it runs only for matched routes [59]. Next.js server actions are reachable public POST endpoints [66]. Broken access control is #1 in the OWASP Top 10:2025 [24].
- **IDOR:** guessable or leaked ids plus a missing object-level check [25]. Answering 403 for a foreign id confirms that it exists.

### Our position
- **Agree with ADR-005, with a label change:** it is not pure RBAC. Roles grant permissions, then attributes (property scope, ownership) narrow them, which is RBAC + ABAC in one `authorize()` call, matching OWASP's preference [23].
- Deny by default, check on every server action and route, and never in middleware alone [23][59]. Foreign or out-of-scope ids return 404, not 403 [25]. Use UUIDs, but never as the control.
- Generated role × permission × scope tests are what OWASP recommends [23].
- Upgrade path: if delegation chains appear (parent ↔ resident, P2 guardian portal), add a relationship table before considering a Zanzibar-style service.

## 7.6 Background jobs and side effects on serverless (F7, F13, F5, ADR-010)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| In-request work | Simple apps | Send the email or generate invoices inside the HTTP request |
| Transactional outbox | microservices.io pattern [26] | Write business rows + an outbox row in one transaction; a relay delivers later |
| Postgres queue with `FOR UPDATE SKIP LOCKED` | pg-boss [28], Graphile Worker [29] | Workers claim rows without blocking each other [27] |
| SQS + Lambda | AWS-native apps | Queue messages; event-source mapping invokes Lambda in batches [30] |
| EventBridge Scheduler | AWS cron replacement | Cron/rate schedules invoking AWS API targets, with retries [32] |

### Where each fails
- **In-request:** Amplify kills SSR at 60 s [60]. Work is lost on timeout, and a retry duplicates it.
- **Outbox:** needs a relay process. Delivery is at-least-once, so consumers must be idempotent [26].
- **SKIP LOCKED queue:** gives "an inconsistent view of the data", fine for queues only [27]. Needs a lease/`locked_until` for crashed workers. Polling load on the primary DB. pg-boss and Graphile Worker assume a long-running worker process, which Amplify does not provide.
- **SQS + Lambda:** at-least-once, with duplicates possible [30][31]. A failed batch redelivers successes unless partial batch responses are enabled [30]. More infrastructure outside the Amplify app.
- **EventBridge Scheduler → our URL:** Scheduler targets are AWS APIs (templated or universal) [32]. Reaching an HTTPS URL means either a Lambda target or an event bus rule with an **API destination**. API destinations time out after **5 s** and retry timeouts (event-bus default up to 24 h / 185 attempts) [33]. A 40 s runner behind an API destination would be timed out and retried, producing overlapping runs.

### Our position
- **Agree** with an outbox plus a DB `jobs` table claimed with `SKIP LOCKED` and leases, processed in ≤ 40 s slices by `/api/jobs/run` (ADR-010). Correctness never depends on the trigger.
- **Disagree with one detail of ADR-010:** EventBridge Scheduler cannot simply call the route. Use a **tiny Lambda as the Scheduler target** (Invoke, timeout ~55 s) that POSTs to the runner with the shared secret. Avoid API destinations because of the 5 s limit [33]. The runner must still be safe if two runs overlap (SKIP LOCKED + leases already give this).
- Every consumer is idempotent on a natural key (ADR-008), as at-least-once delivery demands [26][31].
- Upgrade path (Stage 1): the same `JobRunner` seam moves to SQS + a Lambda worker with partial batch responses [30].

## 7.7 File uploads and private documents (F4, F11, F12, N6, ADR-011)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Upload through the app | Default form posts | Browser → server action → S3 |
| Presigned S3 PUT | Common SPA pattern [35] | Server signs a PUT URL for one key; the browser uploads directly |
| Presigned S3 POST with policy | S3 browser-form uploads [36][37] | Signed policy with conditions (`content-length-range`, `starts-with $Content-Type`, key prefix) |
| Private bucket + presigned GET | Document-heavy SaaS | Bucket blocked from public access [38]; short-lived GET URLs after an authz check |
| Content validation | OWASP File Upload cheat sheet [34] | Allow-list extensions, don't trust `Content-Type`, check magic bytes, rename, limit size |

### Where each fails
- **Through the app:** hits Amplify's 6 MB request cap [60] and burns SSR time.
- **Presigned PUT:** signs headers at request time. It can bind an exact `Content-Length` but has no min/max range like POST's `content-length-range` [36][37]. The `Content-Type` is whatever the client claims [34].
- **Presigned POST:** the size range is enforced by S3, but the content type is still client-declared, so a renamed HTML or SVG passes.
- **Private bucket:** a presigned GET URL is a bearer token until it expires. Inline rendering of attacker-controlled HTML/SVG from our domain risks XSS unless it is served as an attachment with `nosniff` [39][40].
- **Magic-byte checks:** bypassable on their own; OWASP says to combine them with the other controls [34].

### Our position
- **Agree** with a private bucket, Block Public Access, SSE, `org/<orgId>/<uuid>` keys, authorize-then-60 s presigned GET, and `Content-Disposition: attachment` (ADR-011) [38][40].
- **Change in ADR-011:** use **presigned POST** with `content-length-range` (≤ 5 MB) and a `starts-with` content-type condition instead of PUT, so S3 enforces the size cap [36][37].
- **Add:** files start as `pending`. A confirm step reads the first bytes from S3, checks the magic number against the allow-list (JPEG, PNG, PDF), and only then marks the file `available` [34]. Send `X-Content-Type-Options: nosniff` on downloads (via the presigned GET `response-content-*` overrides) [39].
- Residual risk: no malware scanning at Stage 0. Upgrade path: GuardDuty Malware Protection for S3 or a scanning Lambda before `available`.

## 7.8 Recurring billing and proration (F7, ADR-006, ADR-020)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Time-exact proration | Stripe (to the second by default) [41], Chargebee (millisecond default) [42], Recurly (exact second) [43] | Credit unused time on the old price, debit the remaining time on the new one |
| Day-based proration | Chargebee day mode [42], Stripe proration customisation [41] | Fraction = days used ÷ days in period |
| Fixed 30-day month | Many Indian PG operators, by habit | Daily rate = monthly ÷ 30 |
| No proration / change at next bill date | Recurly "at next bill date" option [43], Stripe `proration_behavior=none` [41] | Apply the new price from the next cycle |
| Effective-dated rates | Billing engines generally | Rate rows carry `effective_from`; a cycle picks the rate valid on each day |

### Where each fails
- **Time-exact:** previews differ from final amounts unless the proration timestamp is pinned [41][43]. Residents see odd paise amounts, and hostels charge by day, not second.
- **Day-based on actual days:** February days are worth more than March days. Defensible, but it must be explained on the invoice.
- **Fixed 30:** 31-day months overcharge (31/30), and a full month of daily charges ≠ the monthly rent. Disputes follow.
- **No proration:** a resident who moves out on the 3rd pays for the month. Unfair, and violates F7.2.
- **Crediting unpaid time:** Stripe documents that prorating while an earlier invoice is unpaid can credit time never paid for [41]. The same trap applies to mid-cycle transfers.

### Our position
- Day-based proration on **actual days in the billing period**, with half-open `[start, end)` date ranges in the property timezone, one rounding point per line (§7.2). Show "N of M days × rate" on the line.
- Transfers produce a credit line for the old bed and a debit line for the new bed for the remaining days, computed against the **last billed** price, not the current one (Stripe's "flexible" lesson [41]).
- Rates are effective-dated, and issued invoices are corrected only by adjustments (F7.4). The cycle job is idempotent on `(org, resident, cycle_period)` (ADR-008).
- Residual risk: some operators expect the fixed-30 convention. Make the divisor an org setting (`actual` default, `30` allowed) only if pilot users ask.

## 7.9 Bulk import from spreadsheets (F5, ADR-008, ADR-016)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Direct insert row by row | Simple admin tools | Parse and insert immediately |
| Staging table + dry run | Data-migration tools, ERPs | Parse into `import_rows` with per-row errors; preview; commit in one step |
| Idempotent batches | Mature importers | Batch keyed by file hash; rows keyed by natural key; re-run = no-op |
| Formula-injection escaping | OWASP CSV Injection [44] | Neutralise cells starting with `=`, `+`, `-`, `@`, tab, CR, LF (and full-width variants) |

### Where each fails
- **Direct insert:** a half-imported file on row 3,000 of 5,000. Re-upload duplicates the first 2,999.
- **Staging without chunking:** a 20k-row commit in one request exceeds 60 s [60].
- **File-hash idempotency only:** a corrected file (one cell changed) gets a new hash and re-imports everything unless rows also carry natural keys.
- **Escaping:** prefixing `'` changes the value the user sees. Excel may drop the quoting on save and reopen [44]. Escaping on import corrupts legitimate negatives such as `-500` if applied blindly.

### Our position
- Upload → parse into staging → validate (row-level errors) → dry-run report → confirm → commit in job chunks (ADR-010). This is exactly F5.1–F5.4.
- Idempotency on two levels: batch by file hash (ADR-008) **and** rows by natural key (for example `(org, phone)` for residents, `(org, property, bed_code)` for beds), so a corrected file updates or skips instead of duplicating.
- Formula escaping applies on **export** (ADR-016) per OWASP [44]. On import, store raw values and treat numeric fields as typed numbers, so `-500` stays a number. Text cells that start with a trigger character are escaped only when they are exported again.
- Opening balances post as ledger entries with source `opening_balance` and provenance (F5.4), never as a balance field.

## 7.10 Authentication and sessions (N3, F14.2, ADR-004)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Server-side sessions | OWASP default model [45]; Better Auth DB sessions [67] | Random session id in an httpOnly cookie; state in the DB; revoke = delete row |
| Stateless JWT sessions | Auth.js default when no DB adapter [52] | Signed token in a cookie; no lookup |
| Password hashing | OWASP [46] | argon2id first; scrypt if unavailable (N=2^17, r=8, p=1); bcrypt legacy; PBKDF2 for FIPS |
| MFA | NIST SP 800-63B-4 [47], OWASP MFA [48] | TOTP or phishing-resistant authenticators; email not allowed as an out-of-band authenticator |
| Rate limiting | NIST [47], library built-ins [49] | Limit failed attempts per account (NIST: ≤ 100 consecutive) and per IP |
| Hosted identity | Cognito [53], Clerk [54] | Outsourced user pool, hosted UI, MFA |

### Where each fails
- **JWT sessions:** cannot be expired before their encoded expiry without a server-side blocklist [52], which defeats F14.2 (revoke sessions).
- **DB sessions:** a DB read per request. Libraries add cookie caches to avoid it, and while a cache is valid a revoked session still works until the cache expires [67].
- **Hashing:** scrypt with weak parameters, or bcrypt's 72-byte truncation [46].
- **Email OTP as a second factor:** NIST says email "SHALL NOT be used for out-of-band authentication". Email codes are fine for address verification and recovery only [47].
- **Library rate limiting:** Better Auth stores rate-limit counters **in memory by default** and warns this is unsuitable for serverless. It is also disabled in development by default [49]. On Amplify, each compute instance would count separately.
- **Password policy:** NIST SP 800-63B-4 asks for ≥ 15 characters for single-factor passwords (≥ 8 when part of MFA), no composition rules, and a maximum of at least 64 [47].
- **Hosted identity:** Cognito/Clerk add vendor coupling, seeded demo logins get harder, and per-MAU pricing applies [53][54]. Auth.js lacks built-in 2FA and defaults to JWT [52].

### Our position
- **Agree with ADR-004** (Better Auth, DB sessions, TOTP for privileged roles, scrypt) [50][51][67]. scrypt is OWASP's accepted second choice [46]. Verify the library's parameters meet N=2^17, r=8, p=1 or document the gap.
- **Must change in config:** set Better Auth rate-limit storage to `database` (or secondary storage) and enable it in all deployed environments. Otherwise OTP and login limits are per instance and effectively absent [49].
- Keep the cookie cache off or very short (≤ 60 s) so revocation is near-immediate [67].
- Email OTP is used only for verification and password reset, never as the MFA factor [47]. Privileged roles use TOTP.
- Password rule: minimum 8 characters for MFA-protected staff and 15 for single-factor residents per NIST [47], or accept 8 with a breached-password check as a documented deviation. This is a product decision for the human.

## 7.11 Notifications and reminders (F13, ADR-008, ADR-010)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Fire-and-forget send | Simple apps | Call the provider inline; ignore the result |
| Outbox + idempotent sender | Reliable SaaS | Reminder row keyed by `(invoice, kind, date)`; a job sends and records the provider message id |
| Delivery tracking via provider events | SES via SNS or event destinations [56] | Consume bounce, complaint and delivery events; update status |
| Suppression lists | SES global + account-level lists [55][57] | Never re-send to hard-bounced or complaining addresses |
| Consent / preference centre | Regulated messaging (WhatsApp opt-in, DPDP) | Per-channel opt-in stored with timestamp and source |

### Where each fails
- **Fire-and-forget:** duplicates on retry (SES itself is at-least-once [55]). No record when a resident says "I never got it".
- **Ignoring bounces:** hard bounces count toward the bounce rate. High bounce or complaint rates lead SES to put the account under review or pause sending [58]. One bad import of email addresses can take down password-reset email for every tenant.
- **Shared suppression only:** the global list holds an address for up to 14 days [55]. Without an account-level list, we keep retrying dead addresses.
- **Consent as a boolean:** loses when and how consent was given, which disputes need.
- **Previews leaking data:** amounts or names in push or SMS previews (F13.3).

### Our position
- Outbox row per reminder, unique on `(invoice_id, kind, date)` (ADR-008). The sender records the provider message id, then status (`queued → sent → delivered | bounced | complained`) from SES events [56].
- Enable the SES **account-level suppression list** for bounces and complaints [57], and mirror suppressions into our `contact_channels` table so the UI shows "email undeliverable".
- Add a CloudWatch alarm on SES reputation metrics [58] (N12).
- Consent stored per channel with timestamp, source and actor. Messages carry no amounts or IDs in subjects or previews, only "You have a new notice".
- WhatsApp stays behind a `Notifier` seam; P1 ships in-app + email.

## 7.12 Hosting Next.js on AWS (ADR-015, ADR-012, ADR-019, ADR-020)

### The approaches
| Approach | Who uses it | How it works |
|---|---|---|
| Amplify Hosting SSR | AWS-managed Next.js hosting [59] | Adapter converts the build; static at the edge; SSR in one compute function; middleware in a separate function |
| ECS Fargate (container) | Teams wanting full Node control [64][65] | `next start` in a container behind an ALB; long-running process |
| OpenNext / SST on Lambda | Open-source AWS adapters [61][62] | Splits the Next.js output into Lambda + S3 + CloudFront in your account |
| Vercel | Next.js's own platform [63] | Fluid compute functions; 300 s default duration (800 s max on Pro); 4.5 MB body default |

### Where each fails
| Limit / risk | Amplify [59][60] | Fargate | OpenNext/SST | Vercel [63] |
|---|---|---|---|---|
| Request timeout | 60 s SSR, 10 s middleware | ALB idle timeout, configurable | Lambda ≤ 15 min | 300–800 s |
| Request body | 6 MB | Configurable | Lambda payload limits | 4.5 MB default |
| Background work | None (needs external trigger) | Can run a worker in-process | Separate Lambdas | Platform queues/workflows |
| Versions / features | Next.js ≥ 15.5.15 required, 16.2+ recommended; `proxy.ts` needs 16.2+; no edge runtime for routes | Anything Node supports | Lags new Next.js releases | First-class |
| Ops burden | Lowest on AWS | VPC, ALB, autoscaling, patching | IaC to own and upgrade | Lowest, but outside AWS |
| Region | Mumbai supported | Any | Any | Mumbai region selectable |

- **Amplify:** one compute function for all routes [59], so a slow export competes with page renders. Amplify's own docs say authorization must not live only in middleware [59]. Cache Components/PPR are not listed among supported features [59], which supports ADR-019's choice to keep them off.
- **Fargate:** always-on cost (at least one task) and more to operate, but no request ceiling and a natural home for a job worker.
- **OpenNext/SST:** good AWS parity, but you own the upgrade treadmill.
- **Vercel:** best Next.js fit, but the human chose AWS (ADR-015 accepted).

### Our position
- **Agree with ADR-015** (Amplify in `ap-south-1`). The 60 s and 6 MB limits are absorbed by ADR-010 (chunked jobs) and ADR-011 (direct-to-S3).
- **Pin Next.js ≥ 16.2.** ADR-020 places the request id in `proxy.ts`, which on Amplify needs 16.2+. On 16.0/16.1 Node-runtime middleware fails the build [59]. Middleware gets 10 s [60], so keep it to header work only.
- Background trigger: Scheduler → small Lambda → runner (§7.6).
- Move to Fargate on the triggers in SYSTEM-DESIGN §B5 (sustained jobs > 40 s, need for a persistent worker, or compute contention). The seams in ADR-001 keep this to an adapter change.

## 7.13 Competitor positions (PRD-sourced, not independently verified)

| Vendor (PRD §3) | Ledger / settlement (as advertised) | Bed allocation | Migration / import |
|---|---|---|---|
| RentOk | Deposits, late dues, receipts; reviews cite deposit and notice disputes | Bed and vacancy management | Not documented |
| HostelBuddy | Exit settlement, rent history | Room assignment | Not documented |
| My PG Manager | Ledger, deposits/refunds, partial payments, payment-proof approval | Property/floor/bed hierarchy | Bulk/QR onboarding |
| TrackMyPG | Rent tracking; accounting depth unknown | Bed/room pricing | Bulk import |
| Stayqa | Dues, reminders | Beds, bookings | Not documented |
| SpaceBasic | Fees and reconciliation | Room allotment | ERP compatibility |
| StarRez (intl.) | Billing | Room selection, assignments | Not documented |

Where our design aims to be stronger (claims to prove in demo, not marketing):
- **Trustworthy settlements:** an append-only, balanced ledger with deposit liability separate from revenue, maker-checker on refunds, and a resident-visible history (§7.2). This addresses the deposit and notice disputes reported for incumbents (PRD §3.1, §5).
- **No double allocation:** enforced by a database constraint for every write path, not by UI checks (§7.1).
- **Guided migration:** staging, dry run, row-level errors, idempotent re-runs, and opening balances with provenance (§7.9). Two competitors advertise bulk import, but none documents dry run or idempotency.
- Caveat: PRD §3 notes that capabilities are desk-researched and absences are unverified. Treat this table as positioning, not as evidence.

## References
1. PostgreSQL Documentation, "8.17 Range Types" (exclusion-constraint room reservation example). https://www.postgresql.org/docs/current/rangetypes.html
2. PostgreSQL Documentation, "F.8 btree_gist". https://www.postgresql.org/docs/current/btree-gist.html
3. PostgreSQL Documentation, "13.3 Explicit Locking" (row locks, advisory locks). https://www.postgresql.org/docs/current/explicit-locking.html
4. PostgreSQL Documentation, "13.2 Transaction Isolation". https://www.postgresql.org/docs/current/transaction-iso.html
5. Mews, "Hotel Overbooking: What Hoteliers Should Know". https://www.mews.com/en/blog/hotel-overbooking-strategy
6. Martin Fowler, "Money" (Patterns of Enterprise Application Architecture). https://martinfowler.com/eaaCatalog/money.html
7. Modern Treasury, "Accounting for Developers, Part I". https://www.moderntreasury.com/journal/accounting-for-developers-part-i
8. Square Engineering, "Books, an immutable double-entry accounting database service". https://developer.squareup.com/blog/books-an-immutable-double-entry-accounting-database-service/
9. Stripe Engineering, "Ledger: Stripe's system for tracking and validating money movement". https://stripe.com/blog/ledger-stripe-system-for-tracking-and-validating-money-movement
10. Razorpay Docs, "Validate and Test Webhooks". https://razorpay.com/docs/webhooks/validate-test/
11. Razorpay Docs, "Integration Steps (Node.js)". https://razorpay.com/docs/payments/server-integration/nodejs/integration-steps/
12. Stripe Docs, "Receive Stripe events in your webhook endpoint". https://docs.stripe.com/webhooks
13. Brandur Leach (Stripe), "Designing robust and predictable APIs with idempotency" (2017). https://stripe.com/blog/idempotency
14. Stripe API Reference, "Idempotent requests". https://docs.stripe.com/api/idempotent_requests
15. IETF HTTPAPI WG, "The Idempotency-Key HTTP Header Field", draft-ietf-httpapi-idempotency-key-header-09. https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/
16. Brandur Leach, "Implementing Stripe-like Idempotency Keys in Postgres". https://brandur.org/idempotency-keys
17. AWS Well-Architected SaaS Lens, "Silo, Pool, and Bridge Models". https://docs.aws.amazon.com/wellarchitected/latest/saas-lens/silo-pool-and-bridge-models.html
18. PostgreSQL Documentation, "5.10 Row Security Policies". https://www.postgresql.org/docs/current/ddl-rowsecurity.html
19. AWS Database Blog, "Multi-tenant data isolation with PostgreSQL Row Level Security". https://aws.amazon.com/blogs/database/multi-tenant-data-isolation-with-postgresql-row-level-security/
20. Crunchy Data, "Row Level Security for Tenants in Postgres". https://www.crunchydata.com/blog/row-level-security-for-tenants-in-postgres
21. Citus Data, "Designing your SaaS Database for Scale with Postgres". https://www.citusdata.com/blog/2016/10/03/designing-your-saas-database-for-high-scalability/
22. Pang et al., "Zanzibar: Google's Consistent, Global Authorization System" (USENIX ATC 2019). https://research.google/pubs/zanzibar-googles-consistent-global-authorization-system/
23. OWASP Cheat Sheet Series, "Authorization Cheat Sheet". https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html
24. OWASP Top 10:2025, "A01 Broken Access Control". https://top10.owasp.org/2025/A01_2025-Broken_Access_Control/
25. OWASP Cheat Sheet Series, "Insecure Direct Object Reference Prevention". https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html
26. Chris Richardson, "Pattern: Transactional outbox" (microservices.io). https://microservices.io/patterns/data/transactional-outbox.html
27. PostgreSQL Documentation, "SELECT" (The Locking Clause, `SKIP LOCKED`). https://www.postgresql.org/docs/current/sql-select.html
28. pg-boss (GitHub). https://github.com/timgit/pg-boss
29. Graphile Worker. https://worker.graphile.org/
30. AWS Lambda Developer Guide, "Using Lambda with Amazon SQS". https://docs.aws.amazon.com/lambda/latest/dg/with-sqs.html
31. Amazon SQS Developer Guide, "Amazon SQS at-least-once delivery". https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues-at-least-once-delivery.html
32. Amazon EventBridge Scheduler User Guide, "What is Amazon EventBridge Scheduler?". https://docs.aws.amazon.com/scheduler/latest/UserGuide/what-is-scheduler.html
33. Amazon EventBridge User Guide, "API destinations as targets" (5 s timeout, retries). https://docs.aws.amazon.com/eventbridge/latest/userguide/api-destinations.html
34. OWASP Cheat Sheet Series, "File Upload Cheat Sheet". https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html
35. Amazon S3 User Guide, "Uploading objects with presigned URLs". https://docs.aws.amazon.com/AmazonS3/latest/userguide/PresignedUrlUploadObject.html
36. Amazon S3 API Reference, "POST Policy" (`content-length-range`). https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-HTTPPOSTConstructPolicy.html
37. AWS Networking & Content Delivery Blog, "Implementing secure file uploads to Amazon S3 at the edge: Choosing the right pattern". https://aws.amazon.com/blogs/networking-and-content-delivery/implementing-secure-file-uploads-to-amazon-s3-at-the-edge-choosing-the-right-pattern/
38. Amazon S3 User Guide, "Blocking public access to your Amazon S3 storage". https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html
39. MDN, "X-Content-Type-Options header". https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Content-Type-Options
40. MDN, "Content-Disposition header". https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Disposition
41. Stripe Docs, "Prorations". https://docs.stripe.com/billing/subscriptions/prorations
42. Chargebee Docs, "Proration Mode". https://www.chargebee.com/docs/2.0/proration.html
43. Recurly Docs, "Change subscription" (proration and at-next-bill-date changes). https://docs.recurly.com/docs/change-subscription
44. OWASP Community, "CSV Injection". https://owasp.org/www-community/attacks/CSV_Injection
45. OWASP Cheat Sheet Series, "Session Management Cheat Sheet". https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
46. OWASP Cheat Sheet Series, "Password Storage Cheat Sheet". https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
47. NIST SP 800-63B-4, "Digital Identity Guidelines: Authentication and Authenticator Management". https://pages.nist.gov/800-63-4/sp800-63b.html
48. OWASP Cheat Sheet Series, "Multifactor Authentication Cheat Sheet". https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html
49. Better Auth Docs, "Rate Limit". https://www.better-auth.com/docs/concepts/rate-limit
50. Better Auth Docs, "Two-Factor Authentication (2FA)". https://www.better-auth.com/docs/plugins/2fa
51. Better Auth Docs, "Email & Password" (scrypt hashing). https://www.better-auth.com/docs/authentication/email-password
52. Auth.js, "Session Strategies". https://authjs.dev/concepts/session-strategies
53. Amazon Cognito Developer Guide, "What is Amazon Cognito?". https://docs.aws.amazon.com/cognito/latest/developerguide/what-is-amazon-cognito.html
54. Clerk Docs. https://clerk.com/docs
55. Amazon SES Developer Guide, "Understanding email deliverability in Amazon SES". https://docs.aws.amazon.com/ses/latest/dg/send-email-concepts-deliverability.html
56. Amazon SES Developer Guide, "Setting up event notifications for Amazon SES". https://docs.aws.amazon.com/ses/latest/dg/monitor-sending-activity-using-notifications.html
57. Amazon SES Developer Guide, "Using the Amazon SES account-level suppression list". https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html
58. Amazon SES Developer Guide, "Monitoring your Amazon SES sender reputation". https://docs.aws.amazon.com/ses/latest/dg/monitor-sender-reputation.html
59. AWS Amplify User Guide, "SSR supported features". https://docs.aws.amazon.com/amplify/latest/userguide/ssr-supported-features.html
60. AWS Amplify User Guide, "Quotas for AWS Amplify". https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html
61. OpenNext, "AWS". https://opennext.js.org/aws
62. SST Docs, "Nextjs" component. https://sst.dev/docs/component/aws/nextjs/
63. Vercel Docs, "Vercel Functions Limits". https://vercel.com/docs/functions/limitations
64. AWS, "AWS Fargate". https://aws.amazon.com/fargate/
65. Next.js Docs, "How to self-host your Next.js application". https://nextjs.org/docs/app/guides/self-hosting
66. Next.js Docs, "How to think about data security in Next.js". https://nextjs.org/docs/app/guides/data-security
67. Better Auth Docs, "Session Management". https://www.better-auth.com/docs/concepts/session-management
