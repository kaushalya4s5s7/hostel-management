---
type: spec
feature: <slug>             # must equal the file name: docs/specs/<slug>.md
status: draft               # draft | approved (frozen once approved)
owner: <human>
approved_on:                # YYYY-MM-DD, set when approved
plan: docs/plans/<slug>/
adrs: []                    # e.g. [ADR-005, ADR-014]
requirements: []            # doc 01 ids, e.g. [F3.1, N4, A6]
---

# Spec: <feature name>

## Problem and why now
<one paragraph: who hurts, how we'll know it's fixed>

## Scope
- In:
- Out (explicitly):

## Behaviour (what, not how)
<user-visible behaviour per role; server actions/routes and error codes as deltas against
docs/design/03-api-contract.md; screens and states (empty, loading, error, success)>

## Acceptance criteria
Each one is testable by a unit/integration test (Vitest on real Postgres) or by driving the
app (HTTP or browser with Playwright). Number them, because tickets reference them.
- AC1: Given … when … then …
- AC2:

## Edge cases and failure modes
<empty/huge input, concurrency, retry/duplicate, partial failure, another organisation's or
property's data, wrong role; see docs/design/06-failure-modes-and-scaling.md>

## Non-functional
<latency budget (doc 10 §10.1), limits from env, accessibility (keyboard, 320 px, axe),
observability: what we log/measure>

## Decisions
<new ADR in docs/decisions/08-decisions.md? link it>
