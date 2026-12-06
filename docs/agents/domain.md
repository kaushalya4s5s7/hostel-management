# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase. Layout: **single-context**.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/decisions/08-decisions.md`**: all ADRs live in this one file. Read the entries that touch the area you're about to work in.
- **`docs/design/`** (01–06): the source of truth for requirements, the API contract, the data model and the deep dives. Start at `docs/README.md`.

## File structure

```
/
├── GLOSSARY.md
├── docs/
│   ├── design/                      ← six-step framework (source of truth)
│   ├── decisions/08-decisions.md    ← ADRs, one section each
│   ├── specs/<feature>.md
│   └── plans/<feature>/
└── src/
```

**New ADRs** are appended as a new numbered entry in `docs/decisions/08-decisions.md`, following the existing `## ADR-NNN: <title>` format, with a status of Proposed or Accepted. Don't create `docs/adr/NNNN-*.md` files.

## Use the glossary's vocabulary

When your output names a domain concept (in a ticket title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md` and `docs/design/`. Don't drift to synonyms the glossary explicitly avoids (e.g. say "stay", not "booking" or "tenancy"; "hold", not "booking").

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding it:

> _Contradicts ADR-007 (bed allocation concurrency) in 08-decisions.md, but worth reopening because…_
