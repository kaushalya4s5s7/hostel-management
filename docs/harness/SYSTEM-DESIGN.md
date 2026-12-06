# System Design Methodology (generalised)

> **For the agent reading this:** this is *how the system gets designed* before any spec is
> written, and *which patterns the code must follow*. `METHODOLOGY.md` (same folder) covers
> the build process (spec → tickets → TDD → gates). Apply both.
>
> **Part A** is the general method, independent of domain, stack and hosting platform: the
> design stance, the document pipeline, the pattern catalogue, a playbook per component and
> how the design maps onto different platforms. **Part B** applies it to this project
> (Hostel Management, Next.js) and says which pattern is used where, which ones are
> deliberately not used, and what changes if the hosting platform changes.

---

## Part A: the general method

### A0. The design stance (decide these before anything else)

1. **Classify the problem first** (doc 01 §1.0). Is it *system architecture* (choosing
   services, stores, topology) or *detailed design inside a fixed architecture* (tables,
   constraints, algorithms, races)? Most products and assignments are the second kind,
   because the brief or the platform fixes the architecture. Say so in writing, so nobody
   invents microservices.
2. **One application with seams, not services** (ADR-001 in every project). One codebase,
   one deployment. Put an **interface boundary** wherever scale or a vendor change will later
   force a change (storage, payment provider, notifier, job runner, search strategy, clock).
   Scaling out then becomes a configuration change, not a rewrite.
3. **Only numbers that change a decision get estimated.** Every estimate ends in a
   **Decision:** line. If an estimate has no decision, delete it.
4. **Every non-obvious choice is an ADR that names the rejected alternatives.** "We chose X"
   without "instead of Y because Z" is not a decision.
5. **Build Stage 0 only.** Design Stages 1–3 with *measured* triggers: what breaks first, and
   which seam fixes it. Don't build them.
6. **Spend on the paths users feel.** Accept cheap, slow or eventually consistent behaviour
   on paths they don't (doc 10 §10.2), and write down the trade-offs you accepted.
7. **Production completeness outranks time hints.** If production needs something (health
   checks, limits, safe config, failure handling, audit), it gets designed. If it isn't built,
   it goes in `docs/tech-debt.md` with a trigger.
8. **Assign every edge responsibility to an owner.** TLS, slow clients, body caps, floods,
   private-byte serving, forwarded headers, error pages: each is owned by the platform, a
   proxy, or the app. A component that owns nothing is not added (this is how
   "do we need nginx?" gets answered; see P15).

---

### A1. The design document pipeline (10 numbered docs, written before code)

The numbers are fixed, so "doc 06" always means the same file. Each folder holds one kind of
document. Every doc is short: tables, ids and **Decision:** lines, not essays.

| # | File | Framework step | Gate |
|---|---|---|---|
| 01 | `docs/design/01-requirements.md` | Clarify requirements | Every requirement has an id; every gap has a written assumption |
| 02 | `docs/design/02-estimation.md` | Back-of-envelope | Every configured limit/default traces to a number here |
| 03 | `docs/design/03-api-contract.md` | Interface contract | Single source for tests and the evaluator |
| 04 | `docs/design/04-high-level-design.md` | High-level design | Every access pattern has an index; every write flow states where it commits |
| 05 | `docs/design/05-deep-dives.md` | Deep dives | Each hard problem has a chosen option and a named upgrade path |
| 06 | `docs/design/06-failure-modes-and-scaling.md` | Failure + scale | Every failure row has a handling; every SPOF has a seam |
| 07 | `docs/research/07-research-landscape.md` | Research | Every deep-dive choice is backed here |
| 08 | `docs/decisions/08-decisions.md` | ADRs | No "Proposed" ADR left after grilling |
| 09 | `docs/roadmap/09-implementation-plan.md` | Roadmap | Each row becomes exactly one spec + one plan |
| 10 | `docs/architecture/10-production-architecture.md` | Production architecture | Stage 0 = what is built; every later stage has a trigger |

Grilling also produces two root files: `GLOSSARY.md` and `ARCHITECTURE.md` (see A1.11 and A1.12).

#### A1.1 Doc 01: Requirements (sections, in this order)
- **§1.0 What kind of problem this is.** Architecture or detailed design. What the brief or
  platform fixes. Why one application. Which seams are left.
- **§1.1 Functional requirements** `F1…Fn`, each with sub-ids (`F2.3`), written as rules with
  exact status codes or outcomes. Anything beyond the brief is tagged `[added] An`.
- **§1.2 Non-functional requirements**: a table `ID | Quality | Target / rule` with **numbers**
  (p95, sizes, rates, RPO/RTO, uptime). Typical rows: integrity, correctness under
  concurrency, latency, tenant isolation/privacy, configurability, operability, maintainability,
  cost, secure-by-default, accessibility.
- **§1.3 Key questions and assumptions**: `Question | Assumption | How it changes the design`
  (scale, read/write ratio, durability per data class, latency, cost).
- **§1.4 Interpretation decisions**: `Ambiguity | Decision | Reason`, one row per gap or
  contradiction in the brief.
- **§1.5 Out of scope**: documented, not built.
- **§1.6 Register of added/changed requirements** `A1…An`: `ID | [added]/[changed] | Requirement
  | Why | ADR`. Nothing outside this table changes the contract.

#### A1.2 Doc 02: Estimation
- **§2.1 Inputs (assumed)**, with their source (brief, PRD, assumption).
- **One section per question that could change a decision.** Examples: "Can this run
  synchronously within the time limit?", "How many rows per tenant per year?", "Throughput vs
  the database", "Is caching worth it?", "Does this fit in one function invocation?".
  Each one ends with **Decision:**.
- **Summary table** `Number | Value | Design consequence`.
- **Derived limits**: each configured limit comes from the numbers (upper bound from the
  performance target, lower bound from real usage, abuse bound from the rate limit).
  **Decision: <value>**.

#### A1.3 Doc 03: API / interface contract
- **§3.1 Request path**: a diagram of every stage a request passes through, with the status
  code each stage can return. Plus identity validation and request-ID rules.
- **§3.2 Endpoints / operations**: method + path (or server action name), parameters with
  types and semantics, validation, every status code, example payloads, `[added]` tags.
- **§3.3 Resource shapes**: `Field | Source / meaning`. State traps explicitly (field names
  that mean something other than what they say).
- **§3.4 Error model**: **one envelope** for every layer, plus a table
  `Status | When | Extra headers | Source layer`.

#### A1.4 Doc 04: High-level design
- **§4.1 Topology diagram**, plus which components are optional.
- **§4.2 Data model**: tables/columns, and **constraints that encode invariants** (unique,
  check, exclusion, FK behaviour). List the invariants with numbers. For every non-obvious
  modelling choice, add a short **"Why X instead of Y?"** paragraph.
- **§4.3 Indexes**, built by this rule: *tenant id → equality columns → sort column → range
  columns*. Each index row names the query it serves.
- **§4.4 Request pipeline**: edge → middleware/proxy → authN → authZ → throttle → handler →
  service → data, with what each step rejects.
- **§4.5+ One step-by-step flow per write path**: pseudo-SQL, transaction boundaries (`BEGIN …
  COMMIT`), what happens before and after commit, and what a crash at each step leaves behind.
- **§4.N Module layout**: path → what it owns.

#### A1.5 Doc 05: Deep dives
One section per hard problem, in this format:
**problem → access patterns (when relevant, written *before* indexes) → options table
(`option | gains | cost | verdict ✅/✗`) → choice → why (numbers or citations) → documented
upgrade path.** Races are covered explicitly: name the two concurrent actors and the
statement that serialises them. A worked counter-example beats an adjective (for example,
"GCRA admits 3 calls in 1 s, so it fails the literal AC").

#### A1.6 Doc 06: Failure modes and scaling
- **§6.1 One durability rule per data class** (which inconsistency is acceptable and which
  never is), and the write-ordering table it implies (`Step | Order | If it crashes midway`).
- **§6.2 Failure catalogue**, 15–25 rows of `Failure | Effect | Handling`. Generic rows to
  consider: crash mid-write; partial failure across DB + external system; duplicate
  submit/retry; two writers racing for the same resource; dependency down; dependency slow;
  oversized input; floods; bad config; secret missing or leaked; clock/timezone edge;
  job runs twice; job never runs; webhook arrives twice or out of order; migration fails
  on deploy; connection exhaustion; counter or derived-data drift; app up but a dependency
  broken; tracing a request across layers.
- **§6.3 Single points of failure accepted today**, each with why and the seam that removes it.
- **§6.4 Scaling path, ordered by what breaks first**: `Trigger (measured) | Change | Seam
  already in place`.
- **§6.5 Security gaps closed in Stage 0.** **§6.6 Security gaps noted, not built.**

#### A1.7 Doc 07: Research landscape
Per problem: **approaches table (`approach | who uses it | how`) → where each one fails → our
position**, with real references (papers, standards, vendor docs, engineering blogs).

#### A1.8 Doc 08: Decisions (all ADRs in one file)
`## ADR-NNN: title`, then **Status** (Proposed / Accepted / Rejected / amended + date),
**Context**, **Decision**, **Alternatives** (each with why it was rejected),
**Consequences**, and `[added]`/`[changed]` tags. Benchmark results that decided an ADR are
appended to it.

#### A1.9 Doc 09: Implementation plan
- **§9.1 Features in build order**: `# | feature | delivers | requirement ids | ADRs`, plus
  the **order rationale** (foundations and the error envelope come first; whatever wraps
  everything comes last).
- **§9.2 Files to create or change**, plus any platform constraints discovered (naming,
  packaging, size limits).
- **§9.3 Test matrix**: `Area | Cases`.
- **§9.4 Configuration**: `Env var | Default | Meaning | Feature`.
- **§9.5 Explicitly NOT building.**

#### A1.10 Doc 10: Production architecture
- **§10.1 Latency budget per path**: `Path | Frequency | User feels it? | p95 budget | How we hit it`.
- **§10.2 Trade-offs deliberately accepted**: `We accept… | …instead of paying for… | Why it's OK`.
- **§10.3–10.6 Stage 0 → 3**: for each stage, the assumptions, a diagram, the trigger to
  move up, what changes, which seam makes it a config change, and the cost.
- **§10.7 Summary.**

#### A1.11 `GLOSSARY.md` (output of grilling)
Group terms by area. For each term: a **bold term**, a one-sentence definition, and
`_Avoid_: synonyms`. Call out traps, i.e. API names that mislead. An overloaded word becomes
a bug, so split it into two terms.

#### A1.12 `ARCHITECTURE.md` (output of grilling)
Request-path diagram (with file paths) · codemap `Path | Owns | Key names` · **layers and
allowed dependencies**, enforced by an architecture test whose failure messages say what to
do instead · **invariant → code → test** table · **"where to change X"** table
(`To… | Edit | Then`).

#### Order of work
```
01 requirements ─► 02 estimation ─► 03 contract ─► 04 HLD ─► 05 deep dives ◄─► 07 research
                                                              │
                                   06 failures + scaling ◄────┘   10 production stages
                                                              │
                      08 ADRs (written alongside every choice above, status Proposed)
                                                              │
                         /grill-with-docs (one question at a time, challenge every term)
                                                              │
           ADRs → Accepted/Rejected, GLOSSARY.md, register A1…An, 09 cut to final features
                                                              │
                                      human approves ─► specs (METHODOLOGY.md Phase 2)
```

#### How design flows into the build
- Each **roadmap row** becomes **one spec**. The spec's ACs cite requirement ids (F/N/A) and ADRs.
- Each **failure-catalogue row** that is handled in code needs **a test**, listed in the
  spec's edge cases.
- Each **invariant** goes into AGENTS.md "Invariants" **and** into ARCHITECTURE.md's
  invariant → code → test table.
- Anything designed but not built goes into `docs/tech-debt.md` as
  `impact today | do it when (trigger) | where`.
- A spec that changes a decision appends or amends an ADR. Never silently override one.

---

### A2. Pattern catalogue

Every pattern used gets an ADR and is **enforced by a test or a gate**. "Applies when" says
when the pattern is worth its cost; if a pattern doesn't apply, write down why (Part B does
this).

#### Data and storage
| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P1 | **Separate content from its record** | Bytes/blobs live in storage. A metadata row (owner, name, type, size, key) is the user's view. Deduplicate content only if it saves real cost *and* leaks nothing | Any file/attachment feature | Model constraints, invariant checks |
| P2 | **Derived values from the caller's own rows only** | Every user-visible derived value (is-duplicate, counts, "already exists", stats) is computed only within the caller's tenant/scope, so the API is never an existence oracle | Any shared resource or uniqueness check across tenants | "Other tenant's data reveals nothing" test |
| P3 | **One durability rule per data class** | State which inconsistency is acceptable and which is not, then order writes to match (e.g. bytes → commit row; commit delete → remove bytes after commit) | Any write that spans two systems | Rollback / after-commit tests, sweep job |
| P4 | **Atomic invariants in the database** | A constraint (unique / check / exclusion) or one conditional `UPDATE … WHERE <limit holds>` is the authority. Never read-then-write | Limits, quotas, "only one" rules, balances | Concurrency tests (N racers for the last slot) |
| P5 | **Cached counters only with a reconcile job** | Compute from the truth by default. Add a counter row only if a measured read path needs O(1), and then add a `reconcile` that recomputes it | A hot aggregate is too slow to compute live | `assert_invariants()` after write tests |
| P6 | **Cheap pre-check, authoritative check in the transaction** | Validate and pre-check before expensive work (fail fast). The constraint or conditional update inside the transaction decides | Expensive work before commit (uploads, imports) | Limit tests incl. "limit lowered below current" |
| P7 | **Opaque storage keys** | Storage path = random UUID, never a name or hash, so moving storage or sharding is a config change and URLs leak nothing | Any blob storage | — |
| P8 | **Never edit an applied migration** | New migration per change; keep legacy shims; generated migrations are committed | Any schema | Migration-chain test; "no pending migration" check in verify |

#### Access, isolation, errors
| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P9 | **Tenant isolation at the data-access layer** | Every query is filtered by the caller's tenant (and sub-scope). Another tenant's id → **404, never 403** | Any multi-user/multi-tenant system | Cross-tenant negative tests on every operation |
| P10 | **Validate identity and ids at the boundary** | Identity comes from a verified session or token, never from client input. Every id and key has a strict format before it reaches logs, keys or queries | Always | Auth tests, input fuzz cases |
| P11 | **One error envelope from every layer** | One shape (e.g. `{"error": "...", "details"?}`) from handlers, framework error pages and the edge | Always | Error-shape tests, smoke |
| P12 | **Strict input validation; 400, never silent ignore** | Schema-validate every input; bounds checked; dates explicit about timezone and inclusivity; unknown values rejected | Always | Validation tests |
| P13 | **Owner-checked access to private bytes** | Bytes are served only after an ownership/permission check (internal redirect, signed short-lived URL, or stream). `attachment` + `nosniff` | Any private file | Download tests |

#### Request path and edge
| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P14 | **Thin transport → services → data** | Handlers parse, call one service and shape the output. Business rules and transactions live in services. The data layer imports nothing from the app | Always | Architecture test with "do this instead" messages |
| P15 | **Edge responsibilities, each with a named owner** | List TLS, slow-client buffering, body cap (*above* the business limit so the contract error still fires), per-IP flood limit (looser than the per-user limit), private-byte serving, trusted forwarded headers, edge error pages. Assign each to the platform, a proxy or the app | Always. A proxy is added only if something is unowned | Smoke tests on the deployed edge |
| P16 | **Timeouts at every hop** | Edge, function/app server, DB statement, outbound HTTP to providers | Always | Config review, failure tests |

#### Algorithms and pluggable backends
| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P17 | **Interface + backends + one shared contract suite** | Anything that varies by environment or vendor sits behind an interface. Every backend runs **the same contract tests**. The backend is chosen by env | External providers, storage, limiter, clock | Contract test suite per backend |
| P18 | **Exact algorithm when the requirement is literal** | If a requirement states an exact rule (a rate, a rounding rule, a formula, an example result), implement exactly that and test the literal example | Money, limits, date arithmetic | Example-based tests |
| P19 | **Fail-open vs fail-fast per dependency, in writing** | Health-protection dependencies fail open (with a warning, a metric, and readiness showing it). Correctness dependencies and unsafe config fail fast, at boot where possible | Every dependency | Failure tests, config tests |
| P20 | **Injectable clock** | No `Date.now()`/`new Date()` in business logic. Time comes from a clock passed in, so tests set exact boundary instants | Any time-based rule | Boundary tests with a fake clock |

#### Search and queries
| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P21 | **Access patterns first, then indexes** | List every query shape, then build composite indexes tenant → equality → sort → range. Stable order with a unique tiebreak (`created_at DESC, id DESC`) that is in the index | Any list/search | Query-plan tests on hot paths |
| P22 | **Normalised columns for matching** | Store the case-folded / normalised form (email lower-case, phone in E.164, casefolded name) once at write time | Case-insensitive search, dedup checks | Unicode / normalisation tests |
| P23 | **Benchmark-gated optimisation** | Don't add trigram/FTS/caches until a benchmark at the configured cap shows p95 over budget. The benchmark aborts on any non-success response. Results go into the ADR | Any "maybe we need X for speed" | Benchmark script + ADR |
| P24 | **Bound every unbounded thing** | Page size default + max; size caps on uploads and imports; row caps per batch; bounded in-memory state | Always | Limit tests |

#### Operations
| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P25 | **Config from env only, validated at boot** | Every limit/toggle: env → one validated settings object → README config table. Readable per request where tests override it | Always | Config tests, docs check |
| P26 | **Liveness vs readiness** | `health`: no dependencies. `ready`: checks DB/storage/critical providers and returns 503 naming the failed check. No auth, no rate limit | Always | Health tests; uptime monitor |
| P27 | **Observability by default** | A request ID accepted or generated and echoed; one structured log line per request/operation; rejection **reason codes**; no secrets or PII in logs | Always | Logging tests |
| P28 | **Secure-by-default runtime** | No known secrets, debug off, least-privilege runtime, no schema generation at runtime, security headers, secure cookies | Always (container or platform) | Config checks, header tests |
| P29 | **Release = verify the real artifact** | Verify exactly what ships: a clean extract/clone, built and booted, with the smoke suite run against it (or against the deployed URL) | Always | Release checklist, smoke |

#### Business-system patterns
These apply to any system that moves money, allocates scarce resources or tracks a lifecycle.

| # | Pattern | Rule | Applies when | Enforced by |
|---|---|---|---|---|
| P30 | **Append-only ledger** | Money movements are immutable entries. Corrections are new reversing/adjusting entries. Balances are derived (Σ entries), never stored as editable truth | Any balance, dues, deposits, refunds | No UPDATE/DELETE on ledger (test + DB permission/trigger); balance invariant tests |
| P31 | **Idempotency on every retryable write** | Natural unique keys (one invoice per resident per cycle), idempotency keys for client submits, provider event ids for webhooks. A retry returns the original result | Payments, webhooks, imports, batch runs, form submits | Duplicate-submit and duplicate-callback tests |
| P32 | **Explicit state machines** | Each lifecycle entity has a transition table in one place. Illegal transitions are rejected; every transition writes history | Bookings, invoices, payments, tickets, notices | Transition table tests (legal + illegal) |
| P33 | **Effective dating** | Prices, assignments and stays carry `effective_from/to` (or a range). History is never overwritten; "what was true on date D" is answerable | Rates, allocations, transfers | Temporal query tests |
| P34 | **Snapshot at issue** | Issued documents (invoice, receipt) copy the values they show (rate, names, tax), so later edits never change history | Any issued document | Edit-after-issue test |
| P35 | **Audit trail as data, same transaction** | Actor, time, action, scope, reason and safe before/after are written in the same transaction as the change. Routine roles can't edit audit data | Sensitive or financial changes | "Every mutation audited" test |
| P36 | **Transactional outbox for side effects** | Emails, notifications and provider calls are recorded in an outbox row inside the transaction and dispatched after commit, with retries and dedup | Any side effect triggered by a write | Rollback-sends-nothing test; dispatcher idempotency test |
| P37 | **One authorisation policy, checked at every entry point** | `authorize(actor, action, resource)` combines role × permission × scope × record ownership, deny by default. Every endpoint, server action, export and job calls it | Multi-role systems | Generated permission-matrix tests |
| P38 | **Maker-checker for sensitive operations** | Above a configurable threshold, a different user approves (refunds, write-offs, ledger corrections) | Financial approvals | Self-approval rejected test |
| P39 | **Lazy time-based state** | Expiry-type state (holds, grace periods) is derived by comparing `expires_at` with the clock when reading or writing. Cron is used only for *notifying*, never for *correctness* | Holds, trials, deadlines | Boundary tests with fake clock |
| P40 | **Cache safety for tenant data** | Framework/CDN caches never hold tenant data in a shared scope. Authenticated data is dynamic or cached per user/tenant key only | Any framework with built-in caching | Cross-tenant cache test |
| P41 | **Exact money arithmetic** | Integer minor units (paise/cents). One documented rounding rule. Remainders are allocated deterministically. No floats | Any money | Literal-example tests (e.g. 10000 − 2000 = 8000) |

---

### A3. Component playbooks (the default way to build each component)

These are the defaults for building each common component efficiently and securely. Each
playbook lists its patterns (P#). Deviating from a playbook needs an ADR.

| Component | Design | Security | Validation | Efficiency | Must-have tests |
|---|---|---|---|---|---|
| **Authentication & sessions** | Proven auth library; server-side sessions in the DB (revocable) or short-lived tokens + refresh; MFA for privileged roles; resumable invites with single-use expiring tokens | Hash passwords with argon2/bcrypt; httpOnly + Secure + SameSite cookies; rotate the session on login/privilege change; rate-limit login/OTP/reset; generic "invalid credentials"; revoke all sessions on role removal | Email/phone normalised (P22); OTP length/expiry; token single-use | Session lookup by indexed id; cache nothing sensitive | Revoked session denied immediately; OTP brute force throttled; invite reuse rejected |
| **Authorisation** (P37, P9) | One `authorize(actor, action, resource)` policy: role × permission × scope × ownership; deny by default; multiple roles with an explicit active context | Checked server-side at every entry point (pages, actions, routes, exports, jobs); foreign records → 404; support access time-limited and audited, no silent impersonation | Resource ids validated before lookup | Scope applied in the query (`WHERE org_id = …`), not by filtering in memory | Generated matrix: every role × every action × own/other scope |
| **Multi-tenancy** (P9, P2, P40) | Tenant id on every tenant-owned row; all access through a tenant-scoped data layer; optional DB row-level security as defence in depth | No tenant data in shared caches, logs, file keys or analytics without the tenant id; per-tenant export/close | Tenant id taken from the session, never from input | Every index starts with the tenant id | Cross-tenant read/write/export denied for every module |
| **Input validation & forms** (P12, P11) | One schema per input (shared client + server); server is authoritative; typed result `{ok,data}` or `{error, fieldErrors}` | Reject unknown fields; output encoding by the framework; no raw HTML from users; CSRF covered by the framework/same-site cookies | Bounds, enums, formats, cross-field rules, timezone-explicit dates | Validate before opening a transaction (P6) | Every invalid case → 400/field error; form keeps input after failure |
| **Data model & persistence** (P4, P8, P32, P33) | Relational DB; constraints encode invariants (unique, check, exclusion, FK); state machines with history; effective-dated records; soft archive instead of delete for referenced data | Least-privilege DB user; parameterised queries only; encryption at rest + TLS in transit | DB constraints mirror schema rules | Tenant-first composite indexes (P21); short transactions; pooled connections | Constraint violation tests; migration chain empty → head |
| **Concurrency** (P4, P31) | The DB decides: constraint or conditional update or row lock (`SELECT … FOR UPDATE`) inside one transaction; retries on serialisation failure | — | — | Lock the smallest row set for the shortest time | N parallel racers → exactly one winner; no deadlock |
| **Money & ledger** (P30, P41, P34, P38) | Integer minor units; append-only ledger with account types (receivable, deposit liability, revenue, refund); issued documents snapshotted; corrections as reversing entries | Maker-checker above a threshold; only permitted roles adjust; every entry audited | Amount > 0, currency fixed, refund ≤ refundable balance | Balances by indexed aggregate; materialise only when measured | Literal examples; Σ ledger = invoices − payments ± adjustments; duplicate refund rejected |
| **Files & documents** (P1, P3, P7, P13) | Direct-to-object-storage upload with short-lived signed token → metadata row; private bucket | Allow-listed MIME + magic-byte check; size cap; random keys; downloads via `authorize()` + short-lived signed URL; `attachment` + `nosniff`; malware scan where documents are shared | Type, size, count per record | Bytes never pass through app functions | Other tenant's/resident's file → 404; oversize/wrong type rejected; orphan sweep |
| **Payments & webhooks** (P17, P31, P19) | Provider adapter interface; order created server-side; success established only by a **verified provider signal** (signed webhook or server-to-server verify), never by the client; offline payments recorded by authorised staff | Verify webhook signature with constant-time compare; never store card data; secrets in env; replay window | Amount/currency match the order; known event types only | Webhook handler: verify → store event (unique provider id) → process idempotently → 200 fast | Duplicate/out-of-order webhook → one payment; bad signature → 401; partial payment dues correct |
| **Background jobs & scheduling** (P36, P39, P31) | Outbox/job table in the DB; scheduler triggers a worker; jobs idempotent, chunked, resumable, with attempts + backoff + dead-letter state; time-based correctness is lazy (P39) | Job endpoints authenticated (shared secret / platform signature); jobs run with the tenant scope of the record | Job payload schema-validated | Chunk size from estimation; `SKIP LOCKED` claiming | Job run twice → same result; crash mid-batch → resumes; missed run catches up |
| **Notifications** (P36, P17) | Outbox → channel adapters (in-app, email, SMS/WhatsApp, push); per-user preferences and consent; delivery status stored | No sensitive content in previews/push; unsubscribe/consent honoured; templates escape variables | Recipient in scope; template variables present | Batch sends; provider rate limits respected | One message per intended event; failure visible and retried |
| **Bulk import** (P6, P31, P24) | Upload → parse → map columns → **dry run** (validate all, write nothing) → review → commit by batch id; row-level error report | Formula-injection safe parsing; size/row caps; scoped to the tenant | Row schema, duplicates within file and against existing (in tenant only, P2) | Streamed parsing; chunked inserts in one batch transaction or resumable chunks | Dry run writes nothing; re-commit same batch → no duplicates; invalid rows isolated |
| **Export & reports** (P37, P24) | Same query path as the screen (so counts match); filters recorded on the file; async for large exports | Permission re-checked; CSV formula-injection escaping; exports audited; expiring download links | Filter schema; date range caps | Streamed generation; read-only queries; replicas later | Dashboard count = list count = export rows; unauthorised export denied |
| **PDF / document generation** (P34) | Generated from the immutable snapshot; deterministic numbering per tenant | Stored privately; access via `authorize()` | — | Generate on demand or once at issue, then cache the private file | Re-generation is byte-stable in content; edit-after-issue doesn't change it |
| **Search & lists** (P21, P22, P23, P24) | Server-side filtering, sorting and pagination; stable order with tiebreak; normalised columns | Scope in the query; no wildcard on unbounded data | Sort/filter allow-lists; page size max | Tenant-first indexes; trigram/FTS only after a benchmark | Query plan uses the index; page bounds enforced |
| **Caching** (P40) | Cache public/static data freely; per-user data only with a per-user key; invalidate on write | Never share tenant data across keys | — | Measure hit rate before adding a cache | Cross-tenant cache leak test |
| **Audit trail** (P35) | Append-only audit table written in the same transaction: actor, active role, tenant, action, entity, reason, safe before/after, request id | Not editable by routine roles; no secrets/full ID numbers in diffs; separate restricted audit for sensitive compartments | Reason required for sensitive actions | Indexed by tenant + entity + time | Every mutation writes exactly one audit row |
| **Sensitive data compartments** | Health, safeguarding, identity data in separate tables with their own permissions ("need to know"), never joined into general views | Owner/admin do not get access by default; access logged separately; field-level encryption for highly sensitive values | Minimum necessary fields | — | Ordinary admin denied; access creates an audit row |
| **Privacy & retention** | Data minimisation; consent/legal basis recorded; retention schedule per data class; access/correction/deletion workflows; account closure + export | No unnecessary national-ID collection; masking in UI and logs | Purpose recorded | Retention by scheduled job | Expired data purged/anonymised; export contains only the tenant's data |
| **Signed tokens / passes** (P39) | Short-lived signed tokens (e.g. QR passes, invites, links) with expiry and revocation list | Signature + expiry + revocation checked server-side; no stale offline acceptance | Token format strict | Stateless verify + small revocation lookup | Expired/revoked token rejected |
| **Offline & sync** | Limited, encrypted, expiring cache of authorised data; queued writes with client ids; server resolves conflicts and shows them for review | Device authorisation; remote wipe on revoke; critical checks never decided from stale cache | Queued writes re-validated on sync | Delta sync | Replay of a queued write is idempotent; conflict surfaced, not silently overwritten |
| **Public API & outbound webhooks** | Versioned API with scoped API keys; outbound webhooks signed, retried with backoff, delivery log; external id mapping | Keys hashed at rest, scoped, revocable; rate limited per key | Same schemas as the UI | Pagination + cursor | Wrong-scope key denied; retried webhook carries the same event id |
| **SSO & enterprise identity** | OIDC/SAML via library; identity mapped to tenant scope | Strict issuer/audience checks; JIT provisioning only into the mapped tenant | — | — | Token from another tenant's IdP rejected |
| **Configurable modules & entitlements** | Per-tenant module toggles + plan entitlements checked by one function; quotas enforced atomically (P4) | Never paywall security/export/safety data; read-only grace on non-payment | — | Entitlements cached per request | Over-quota rejected; disabled module hidden *and* denied server-side |
| **Rate limiting & abuse** | Platform/edge flood limit + per-user/per-key limits on expensive or sensitive actions | Throttle auth, OTP, invites, exports, uploads | — | Limiter state in a shared store when > 1 instance | Burst rejected with `Retry-After` |
| **Config & secrets** (P25, P28) | One validated env module; fail at boot on unsafe config | Secrets only in the platform secret store; `.env.example` without values; rotateable | Types, ranges, required-in-production rules | — | Missing/invalid env → boot fails with a clear message |
| **Observability & ops** (P26, P27) | Request id, structured logs, metrics for errors/latency/job backlog/payment mismatch; alerts with owners; health + readiness; backups + restore drill | No PII/secrets in logs | — | Sampling for high-volume logs | Log line shape test; readiness 503 on DB down |
| **Frontend UX** | Design system (tokens, components); every screen has loading, empty, error and success states; optimistic UI only where reversible; double-submit prevented | No sensitive data in client bundles or URLs; server decides visibility | Inline field errors from the server result | Server rendering for data pages; pagination; code splitting | E2E per journey; keyboard-only path; 320 px layout |
| **Accessibility & i18n** | WCAG 2.2 AA; labels not colour alone; locale-aware dates/currency; translatable strings from day one | — | — | — | Automated a11y scan per page; locale formatting tests |
| **AI features (optional)** | Deterministic data first; AI only summarises; human review before action | No sensitive data sent without legal basis; outputs labelled | — | Cost caps | No fabricated values; disabled by default |

---

### A4. Platform mapping (the design is platform-independent; the owners change)

The patterns, data model, contract and code layers **do not depend on the hosting platform**.
Only *who owns each edge responsibility* (P15) and *which backend sits behind each seam*
(P17) change. A platform switch is therefore an ADR + configuration + infrastructure work,
not a redesign.

| Concern | Managed serverless (e.g. Vercel) | AWS | Self-hosted VM / container |
|---|---|---|---|
| App runtime | Platform functions | Amplify Hosting, or ECS Fargate / App Runner (container), or Lambda via OpenNext/SST | Node server in a container behind a proxy |
| TLS, slow clients, body cap | Platform edge | CloudFront + ALB (or Amplify) | nginx / Caddy |
| Flood / WAF | Platform firewall | AWS WAF on CloudFront/ALB | nginx limits / fail2ban / Cloudflare |
| Database | Managed Postgres (marketplace) | RDS / Aurora PostgreSQL + RDS Proxy | Postgres container/VM + backups |
| Object storage | Platform blob store or S3-compatible | S3 (private) + presigned URLs, KMS | MinIO / local disk |
| Scheduler + jobs | Platform cron → job route + DB outbox | EventBridge Scheduler → SQS → worker (Lambda/ECS) | cron + worker process |
| Email / SMS | Provider API (e.g. Resend) | SES / SNS / Pinpoint | Provider API |
| Secrets | Platform env vars | Secrets Manager / SSM Parameter Store | Vault / env files with strict permissions |
| Logs, metrics, alerts | Platform logs + drain | CloudWatch Logs/Metrics/Alarms, X-Ray | Loki/Grafana/Prometheus |
| Infrastructure as code | Mostly none (project settings) | **Required**: CDK / Terraform / SST | Ansible / compose / Terraform |
| CI/CD | Git integration, preview per PR | GitHub Actions with OIDC → deploy | GitHub Actions → SSH/registry |
| Ops burden | Lowest | Medium–high (networking, IAM, VPC, patching) | Highest |

**Rule:** code talks only to seams (`FileStorage`, `JobRunner`, `Mailer`, `PaymentProvider`,
`Clock`, DB via the data layer). No platform SDK is imported outside its adapter. This is
what keeps a platform change from touching business code.

---

### A5. Scale stages (template)

Stages are defined by **measured triggers**, not by guessed user counts. For each stage write:
the assumptions, a diagram, what changes, **which seam already makes it a config change**,
and the cost.

| Stage | Typical shape | Move-up trigger (measured) |
|---|---|---|
| **0 (build this)** | One app (one deployment) + one primary DB + object storage + simplest job runner | Whatever doc 02 says breaks first |
| 1 | Production HA: stateless app replicas or serverless functions, managed DB with pooling/backups, durable queue | p95 breach, job backlog, uptime SLO |
| 2 | Read replicas for reporting, search index, keyset pagination, async heavy work | Report/search p95, deep paging, data growth |
| 3 | Shard by tenant id (every index already starts with it), regional data | Data > one DB, regional latency or residency |

Before Stage 1, app instances must be **stateless**: shared state in the DB or a shared store,
bytes in object storage, sessions in the DB or signed cookies.

---

### A6. Checklist the design must pass before specs

- [ ] Problem type stated; monolith-with-seams justified (or rejected) in an ADR
- [ ] Every requirement has an id (F/N/A); every gap has a written assumption; `[added]` register complete
- [ ] Every configured default traces to an estimate with a **Decision:** line
- [ ] Contract has every operation, status code and the single error envelope
- [ ] Data-model constraints encode the invariants; every access pattern has a tenant-first index
- [ ] Each write path has a step-by-step flow with its commit point and crash behaviour
- [ ] Each hard problem: options → choice → why → upgrade path, backed by doc 07
- [ ] Durability rule stated; failure catalogue complete; SPOFs listed with their seam
- [ ] Every edge responsibility has an owner (P15); fail-open / fail-fast decided per dependency
- [ ] Latency budget per path; accepted trade-offs listed
- [ ] Stage 0 defined; Stages 1–3 have measured triggers
- [ ] All ADRs Accepted/Rejected after grilling; GLOSSARY has the avoided synonyms
- [ ] Roadmap: features in order with a rationale, each mapped to requirement ids + ADRs; NOT-building list
- [ ] ARCHITECTURE.md: layers + allowed dependencies + invariant → code → test table
- [ ] Human approval recorded in `docs/PIPELINE.md`

---

## Part B: applying it to Hostel Management

**Inputs:** `docs/product/PRD.md` (the product, FR-01…FR-41) and the TrainX assignment brief:
Next.js for frontend *and* backend, any CSS component library, deployed to a public live link,
a public GitHub repo, a functional product (not a prototype), and evaluation on AI usage,
phases, UI/UX, testing/edge cases and code quality.

**Scope:** PRD **Phase 1, FR-01…FR-17** (commercial MVP), built to production standard, with
seams so that Phase 2 (FR-18…FR-35) can be added without rework.

Everything below is a **proposal**. It becomes final only when the ADRs are Accepted in grilling.

### B0. Stance applied

| Stance | For this project |
|---|---|
| Problem type | **Detailed design inside a fixed architecture.** Next.js full-stack and a live deployment are mandated. The real design work is the data model, constraints, money rules, races, authorisation and lifecycle state |
| One app with seams | One Next.js app, one Postgres DB. Seams: `PaymentProvider`, `Notifier`, `FileStorage`, `Clock`, `JobRunner`, `Mailer` |
| Estimate only what decides | PRD test sizes 20 / 200 / 20,000 beds per organisation (§13) drive the decisions in doc 02 |
| Stage 0 only | AWS Amplify Hosting (Next.js SSR compute) + PostgreSQL + private S3 + SES + scheduler → outbox. SQS, replicas and shards stay on paper with triggers (B5) |
| Spend where users feel it | Dashboard, occupancy board, resident portal, payment recording. Accept slower: exports, invoice batch runs, reminders |
| Production completeness | Audit, idempotency, isolation, health, backups, exports are designed even where the PRD calls them "basic" |

### B1. Edge responsibilities: do we need nginx? **No**

| Edge responsibility (P15) | Owner here | Why |
|---|---|---|
| TLS / HTTPS | Amplify (managed CloudFront + ACM certificate) | Automatic certificates, custom domain |
| Slow-client buffering (slowloris) | Amplify's CloudFront edge | Compute functions receive complete requests |
| Body-size cap above the business limit | Amplify SSR limit (**6 MB per request**) + app limits | Files go **directly from the browser to private S3** with a short-lived presigned URL; the app stores only the metadata row (P1) |
| Per-IP flood limit | AWS WAF attached to the Amplify app (rate-based rules) + app rate limits on auth/OTP | Auth library limiter for login/OTP (PRD §13 "OTP rate limits") |
| Private-byte serving | App issues a **short-lived S3 presigned URL** after `authorize()` | Same guarantee as P13 without a proxy |
| Trusted forwarded headers | Amplify/CloudFront set them | Read client IP only from platform headers |
| Edge error pages in the envelope | App `error`/`not-found` handlers + route-handler envelope | Platform errors are rare and outside the app contract |

**Decision:** no reverse proxy. Each responsibility has an owner, so nginx would own nothing.
Recorded as an ADR alternative. **Trigger to revisit:** moving to self-hosting on a VM or
container (EC2), at which point nginx/Caddy (or an ALB) owns rows 1–4 and 6 again.

### B2. Pattern map: what is used where

`Use` = as written · `Adapt` = the idea is kept, the mechanism changes · `Skip` = not
needed, reason given.

| # | Verdict | Where in this product (PRD FR) | Enforced by |
|---|---|---|---|
| P1 | Adapt | ID documents, agreements, complaint photos, receipts, expense bills (FR-04, 10, 11, 12): metadata row + private object. **No cross-tenant dedup**: identity documents must never be shared or compared | Model constraints; upload tests |
| P2 | Use | Duplicate-resident check (FR-04 "duplicate review") and import duplicate detection (FR-05) run **within the organisation only**; a phone number known to another org reveals nothing | Cross-tenant "reveals nothing" test |
| P3 | Adapt | **Files:** object first → commit row; orphans swept. **Money:** see P30. **Side effects:** see P36 | Rollback tests |
| P4 | **Use (critical)** | No overlapping active stays per bed (FR-03 "concurrent assignment permits one winner"); refund ≤ refundable balance (FR-10); plan bed/property quota (FR-17); one invoice per resident per cycle (FR-07) | Postgres exclusion/unique constraints; N-racer concurrency tests |
| P5 | Skip (by default) | Occupancy and dues are computed live: at ≤ 20k beds, indexed aggregates fit the 2 s p95 (doc 02). Reconciliation exists as a **product feature** (FR-09), not a cache. An `invariants` script checks ledger = invoices − payments | Invariant script in tests |
| P6 | Use | Import dry run validates everything before any write (FR-05); upload size/type pre-check before issuing a token | Import and upload tests |
| P7 | Use | Object keys `org/<orgId>/<uuid>`, never file names | — |
| P8 | Use | Committed SQL migrations; "no pending migration" check in verify | Migration test |
| P9 | **Use (critical)** | Org scope + **property scope** + record ownership (resident sees own records, FR-15). Foreign id → 404 | Generated cross-tenant and cross-property tests (PRD §7, §13) |
| P10 | Adapt | Identity from a server-side session (cookie), never from a header or body; all ids validated as UUIDs | Auth tests |
| P11 | Adapt | Route handlers: `{error, details?}`. Server actions: typed `Result` (`ok/data` or `error/fieldErrors`). UI shows readable errors and keeps input (PRD §11) | Error-shape tests |
| P12 | Use | Zod schemas on every action and route; dates explicit (IST display, UTC storage, inclusive ranges) | Validation tests |
| P13 | Use | Documents, receipts and invoices only via `authorize()` + short-lived signed URL; `attachment` + `nosniff` | Download tests |
| P14 | Use | `app/` (pages, actions, routes: thin) → `server/<module>/service` → `server/db`. UI components never import the DB | Architecture test (dependency rules) |
| P15 | Adapt | See B1: no nginx | Smoke tests on the live URL |
| P16 | Adapt | Function `maxDuration`, Postgres `statement_timeout`, timeouts on provider calls | Config review |
| P17 | Use | `PaymentProvider` (fake + Razorpay test mode), `Notifier` (in-app + email; WhatsApp later), `FileStorage`, `Clock`. One contract suite per interface | Contract tests |
| P18 | Use | Literal PRD examples become tests: deposit 10000 − 2000 deductions = 8000 refundable (FR-10); proration rule; late-fee rule | Example tests |
| P19 | Use | DB: fail fast. Email: fail open, delivery marked failed and retried (FR-13 "delivery failure visible"). Payment provider down: offline recording still works (FR-08). Bad env: fail at boot | Failure tests |
| P20 | **Use (critical)** | Billing cycles, proration, hold expiry, notice periods, late fees, grace periods: all date logic takes `Clock` | Fake-clock boundary tests |
| P21 | Use | Every index starts with `org_id`; access patterns listed in doc 05 first; query-plan tests only for hot paths (board, dues list, ledger) | Query-plan tests |
| P22 | Use | Phone in E.164, email lower-cased, normalised resident name for search and duplicate review | Normalisation tests |
| P23 | Use | No trigram/FTS/cache until a benchmark at 20k beds misses the 2 s p95 | Benchmark script |
| P24 | Use | Page size max, import row cap, file size cap, export row cap, batch chunk size | Limit tests |
| P25 | Use | One zod-validated `env` module; README config table | Config test |
| P26 | Adapt | `/api/health` (no dependencies), `/api/ready` (DB + storage); used by an external uptime monitor (PRD §13 99.9%, measured externally) | Health tests |
| P27 | Adapt | Request ID + structured JSON logs (platform log drain); reason codes; no PII/ID numbers in logs | Logging tests |
| P28 | Adapt | No container. Secrets in platform env vars only; `.env.example` without values; CSP + security headers; httpOnly/secure/SameSite cookies; MFA for owner/admin (PRD §13) | Header and config tests |
| P29 | Adapt | CI: clean clone → install → build → test. Release: deploy, then smoke + E2E **against the live URL** | Release checklist |
| P30 | **Use (critical)** | Resident ledger (FR-09): charges, payments, adjustments, deductions, refunds as immutable entries; **deposit is a separate liability account**, never revenue (FR-11) | No-update/no-delete check; balance invariants |
| P31 | **Use (critical)** | Webhook event id unique (FR-08 "duplicate callbacks create one payment"); unique invoice per cycle (FR-07 "rerunning creates no duplicates"); import batch key (FR-05); one refund per settlement (FR-10); idempotency key on payment-recording forms | Duplicate tests |
| P32 | Use | Bed (vacant / reserved / occupied / cleaning / maintenance / blocked), stay, invoice, payment (pending / succeeded / failed / reversed), complaint, notice, settlement | Transition tests |
| P33 | Use | Stays as date ranges; transfer = close old + open new in one transaction (FR-03); rates with `effective_from` | Temporal tests |
| P34 | Use | Invoice lines and receipts snapshot rate, names and period; corrections via adjustments (FR-07) | Edit-after-issue test |
| P35 | Use | "Important changes are auditable" is in **every** FR-01…17 AC | "Every mutation audited" test |
| P36 | Use | Announcements, reminders, invites, receipts by email: outbox row in the transaction, dispatched by a cron/after-commit worker with dedup (FR-13 "one reminder per intended event") | Outbox tests |
| P37 | **Use (critical)** | Role table in PRD §7 → permission matrix; every server action, route, export and job calls `authorize()`; maintenance staff cannot see finance/identity (FR-14) | Generated permission-matrix tests |
| P38 | Use | Refunds and ledger corrections above a configurable threshold need a second approver (PRD §7) | Self-approval test |
| P39 | Use | Bed holds expire by `expires_at` (FR-03 "expire holds"); trial/grace periods (FR-17). Cron only sends reminders | Fake-clock tests |
| P40 | **Use (critical)** | Next.js 16 enables Cache Components: tenant data is never in a shared cache; authenticated pages and data are dynamic | Cross-tenant cache test |
| P41 | Use | Amounts in integer paise (INR); one rounding rule; proration remainder rule | Example tests |

**Not used, with reasons:** content-addressed dedup (P1 dedup part): a privacy risk for IDs and
no cost problem. Exact sliding-window limiter (P18 limiter case): there is no literal rate
requirement in the PRD. nginx/container (P15/P28 mechanisms): see B1. Redis: no state needs
it, since jobs use the DB outbox + cron and rate limiting uses the auth library + firewall.
Counter rows (P5): live aggregates are fast enough.

### B3. What each design doc will contain for this product

| Doc | Hostel-specific content |
|---|---|
| 01 | §1.0 detailed design; F1…F17 mapped 1:1 to PRD FR-01…FR-17 with sub-ids; N1…N15 from PRD §13; assumptions (launch segment = commercial PG/hostel, India, INR, IST); interpretations (e.g. "WhatsApp" → channel interface, email + in-app built); register A1…An (demo mode, health endpoints, request ID…) |
| 02 | Rows per org per year at 20k beds; invoice batch size vs function time limit; dashboard aggregate cost vs 2 s p95; storage per resident; email volume per cycle; DB connections under serverless. Each ends with **Decision:** |
| 03 | Server actions per module + route handlers (webhooks, exports, files, cron, health); the `Result` type and the `{error}` envelope; status codes |
| 04 | Topology (browser → Amplify/CloudFront → Next.js SSR compute → PostgreSQL / S3 / SES / payment provider); data model with exclusion/unique/check constraints; tenant-first indexes; flows: allocate bed, transfer, check-in, generate cycle, record payment, webhook, checkout + settlement, import commit |
| 05 | Deep dives: bed allocation concurrency; billing cycles + proration; payment idempotency + reconciliation; ledger + deposit liability; authorisation model (role × permission × scope); file upload + private access; outbox + reminders dedup; plan entitlements; import dry run/commit; tenant-safe caching |
| 06 | Durability rules (files, money, side effects); 20-row failure catalogue; SPOFs (single DB region, single provider) with seams; scaling path; security gaps closed/noted (DPDP-aware data minimisation, no Aadhaar by default) |
| 07 | Ledger patterns (double-entry vs single-entry), payment webhook idempotency (provider docs), exclusion constraints for bookings (Postgres docs), RBAC/ABAC models, outbox pattern, competitor positions from PRD §3–4 |
| 08 | ADR-001 one Next.js app with seams; ADR-002 Postgres; ADR-003 ORM/migrations; ADR-004 auth + sessions + MFA; ADR-005 tenant isolation strategy; ADR-006 money + ledger; ADR-007 allocation concurrency; ADR-008 idempotency; ADR-009 payments provider; ADR-010 jobs (cron + outbox); ADR-011 file storage; ADR-012 no edge proxy; ADR-013 UI system; ADR-014 testing strategy; ADR-015 deployment + CI |
| 09 | Features in dependency order (PRD §14): foundation (auth, orgs, roles, audit, tenancy) → properties + inventory → residents → allocation + check-in → billing → payments + ledger → checkout + settlement → maintenance → staff + tasks → announcements + reminders → resident portal → expenses + reports + dashboard → bulk import → subscriptions + support; test matrix; config table; NOT building (FR-18…41) |
| 10 | Latency budget (dashboard, board, portal, payment record, exports); accepted trade-offs; Stage 0 → 3 on AWS (Amplify → ECS/EC2 when a trigger fires) |

### B4. PRD component coverage: which playbook serves which requirement

Built in Phase 1 (FR-01…17) unless marked. Later phases reuse the same playbooks, so nothing
built now needs redesign.

| Playbook (A3) | PRD requirements | When |
|---|---|---|
| Authentication & sessions | §13 auth (OTP limits, MFA for privileged roles, session revocation); FR-04 resumable invitation; FR-14 revocation | Phase 1 |
| Authorisation | §7 role table (15 roles), FR-14 least privilege, FR-15 own records only | Phase 1 (roles for Phase 1 modules; others added with their modules) |
| Multi-tenancy | FR-01 "one organization cannot access another"; §13 isolate records, files, caches, jobs | Phase 1 |
| Input validation & forms | §11 preserve input, readable errors, no duplicate submissions | Phase 1 |
| Data model / concurrency | FR-02 unique bed ids, blocked beds; FR-03 one winner, transfer preserves billing; FR-06 check-in once | Phase 1 |
| Money & ledger | FR-07 cycles, proration, adjustments; FR-08 partial/advance; FR-09 ledger, deposit liability; FR-10 settlement 10000 − 2000 = 8000; FR-11 deposits not revenue | Phase 1 |
| Files & documents | FR-04 identity docs/agreements; FR-12 photos; FR-11 receipts; FR-15 documents | Phase 1 |
| Payments & webhooks | FR-08 provider confirmation, duplicate callbacks, pending/failed/reversed | Phase 1 (provider in test mode + offline) |
| Background jobs | FR-07 cycle generation; FR-13 scheduled reminders; FR-17 renewals/grace | Phase 1 |
| Notifications | FR-13 in-app/email/WhatsApp, delivery status, consent | Phase 1: in-app + email; WhatsApp behind the channel interface |
| Bulk import | FR-05 templates, mapping, dry run, idempotent batch, opening balances | Phase 1 |
| Export & reports / PDF | FR-07 PDF invoices; FR-08 receipts; FR-11 reports; FR-16 CSV/Excel/PDF exports | Phase 1 |
| Search & lists | §11 global search by resident/room/payment; FR-16 drill-down | Phase 1 |
| Audit trail | "Important changes are auditable" in every FR-01…17 AC; §13 audit | Phase 1 |
| Privacy & retention | §13 privacy, DPDP note, no unnecessary Aadhaar; FR-15 post-checkout access | Phase 1 (minimisation, masking, retention config); deletion workflows documented |
| Configurable modules & entitlements | FR-17 plans, trials, quotas, read-only grace; §6 configurable modes | Phase 1 |
| Observability / config / health | §13 observability, availability 99.9%, backup/DR | Phase 1 |
| Frontend UX, accessibility | §11 design system, occupancy board, command centre, WCAG 2.2 AA, 320 px | Phase 1 |
| i18n | §11 locale-aware dates, INR; FR-34 Hindi/regional | Phase 1: locale formatting + translatable strings; languages Phase 2 |
| Sensitive data compartments | FR-21 safeguarding, FR-29 health | Phase 2 |
| Signed tokens / passes | FR-19 QR gate passes, FR-20 visitors | Phase 2 |
| Offline & sync | FR-33 | Phase 2 |
| Public API & outbound webhooks | FR-35 | Phase 2 |
| SSO | FR-37 | Phase 3 |
| AI features | FR-41 | Future (not built) |

### B5. Hosting decision: AWS Amplify Hosting (ADR-015, Accepted)

**Decision (human, 2026-12-06):** deploy on **AWS Amplify Hosting**, using AWS services
(SES, S3, SQS, EventBridge…) where needed. Move to ECS/EC2 only if a measured need exceeds
what Amplify allows (triggers below). The design does not change, because code talks only to
seams; only the backends behind them and the edge owners (B1) are AWS-specific.

#### What Amplify gives us (AWS docs, checked 2026-12-06)
| Fact | Value | Design consequence |
|---|---|---|
| Next.js support | 15.5.15+; **16.2+ recommended** (we use 16.5); Node.js 24 runtime | Supported; `proxy.ts` works on 16.2+ |
| Pages, route handlers, server actions | Run in one SSR compute function | Fits the single-app design (ADR-001) |
| Middleware / `proxy.ts` | Separate function, **~10 s timeout** | Keep proxy logic tiny (session cookie presence, request id); real authZ stays in services (P37) |
| SSR invocation timeout | **60 s** | Long work (invoice cycles, imports, exports, reminders) runs as **chunked, resumable jobs** (< 60 s per chunk) |
| Request size | **6 MB** per SSR request | Uploads go direct to S3 by presigned URL; imports upload the file to S3 first |
| Memory | 2,048 MB per invocation | Stream large exports/imports, never load whole files |
| Edge runtime routes | **Not supported** | All routes use the Node.js runtime |
| Streaming, ISR, `revalidatePath`/`revalidateTag`, image optimisation | Supported | — |
| Cache Components / PPR, `after()` | **Not stated** | Risk: verified by deploying the Phase 0 skeleton first (walking-skeleton gate); fall back to dynamic rendering if needed |
| Private resources | VPC access via a network connector; subnets need a **NAT gateway** route | Private RDS costs a NAT gateway (~US$30+/month): see open decision 1 |
| Regions with SSR | Includes **Asia Pacific (Mumbai)** | Deploy in `ap-south-1`: data stays in India (PRD §13 DPDP note) |
| Environment variables | Total ≤ 4 KB; secrets better in Secrets Manager/SSM | Validated env module (P25); large secrets fetched at runtime |

#### Seam backends on AWS
| Seam | Stage 0 backend | Later (trigger) |
|---|---|---|
| `FileStorage` | S3 private bucket (SSE, block public access), presigned POST (size range enforced) / GET (ADR-011) | GuardDuty malware scanning |
| `Mailer` / `Notifier` email | **Amazon SES** (domain verified, DKIM; out of sandbox before go-live) | — |
| `JobRunner` | DB outbox/job table + **EventBridge Scheduler → a tiny Lambda** that calls the authenticated job route every few minutes (Scheduler can't call HTTPS directly; API destinations time out at 5 s); each run works < 40 s | **SQS + Lambda worker** when job backlog or chunk time grows (measured trigger in doc 06) |
| `PaymentProvider` | Simulated (default) + Razorpay test mode, signed webhooks, offline recording (ADR-009) | Live keys after KYC |
| Secrets | Secrets Manager / SSM Parameter Store | — |
| Logs/metrics | CloudWatch (Amplify compute logs) + alarms | X-Ray tracing |
| Infra as code | **AWS CDK (TypeScript)** for S3, SES, scheduler, WAF, IAM, alarms (and RDS if chosen) | — |

#### Decisions taken in Phase 1 (formerly open)
1. **Database:** RDS PostgreSQL 16 with a public, TLS-enforced endpoint at Stage 0; private
   subnets + NAT on the documented trigger (ADR-002, doc 10 §10.8.1). Aurora DSQL stays
   **rejected**: it lacks the constraints our invariants rely on (P4).
2. **AWS credentials for SSR code:** the Amplify **compute IAM role** (no long-lived keys),
   scoped to the S3 bucket, SES identity and nothing else (ADR-015).
3. **SES sandbox:** production access is requested in the `release` feature, before go-live;
   until then delivery failures are visible to staff (doc 06).

#### Changes to the rest of the plan
| Area | Change |
|---|---|
| ADRs | ADR-012 edge = Amplify CloudFront + WAF (no nginx); ADR-015 Amplify Hosting (+ CDK for the surrounding AWS resources); ADR-010 jobs = outbox + EventBridge Scheduler → Lambda (SQS on trigger) |
| Roadmap (09) | Feature 0 `foundation` includes a **walking skeleton deployed to Amplify** to prove the platform early; the CDK stack (S3, SES, Scheduler + Lambda, WAF, alarms) grows with the features that need each resource and is completed in `release` |
| Doc 02 | Batch sizes derived from the 60 s timeout and 6 MB request limit |
| Doc 06 | Rows for: SSR timeout mid-chunk (resume), proxy timeout (500), SES bounce/complaint, scheduler missed run (catch-up), NAT/VPC failure (if private RDS), IAM misconfiguration, region outage (backups + restore) |
| Doc 10 | Stage 0 = Amplify + Postgres + S3 + SES + Scheduler. Stage 1 = SQS workers, RDS Multi-AZ + RDS Proxy. Move to **ECS Fargate/EC2** only on these triggers: requests needing > 60 s or > 6 MB, long-lived connections (WebSockets), custom runtime/OS needs, or cost at sustained high traffic |
| Release check | CDK diff reviewed → deploy → smoke + E2E against the live Amplify URL; restore drill from a DB snapshot |
