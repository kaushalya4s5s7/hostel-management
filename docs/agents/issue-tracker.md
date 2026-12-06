# Issue tracker: Local Markdown

Specs and tickets for this repo live as markdown files under `docs/`. **Never publish to GitHub Issues or any remote tracker.** The files themselves are the visible history of the process.

## Conventions

- **Spec**: one file per feature at `docs/specs/<feature-slug>.md`, written from `docs/harness/spec-template.md`. Acceptance criteria are numbered (AC1, AC2…). A spec is frozen once `Status: approved`.
- **Tickets**: one folder per feature at `docs/plans/<feature-slug>/`, one file per ticket at `docs/plans/<feature-slug>/NN-<slug>.md`, numbered from `01`. Never use a single combined tickets file.
  - Each ticket is a markdown file with **YAML frontmatter** (`type: ticket`, `id`, `feature`, `status`, `spec`, `depends_on`, `acs`), per `docs/harness/ticket-template.md`. `python3 scripts/plan.py validate` checks it in `scripts/verify.sh`.
  - `docs/plans/<feature-slug>/progress.md` records what is done, what is blocked, and notes for the next session.
- Triage state is the frontmatter `status:` field (role strings in `triage-labels.md`, plus `claimed`, `blocked`, `resolved`).
- Comments and conversation history are appended to the bottom of the file under a `## Comments` heading.
- Nothing except specs goes in `docs/specs/`, and nothing except plans/tickets goes in `docs/plans/`.

## When a skill says "publish to the issue tracker"

Create a new file under `docs/plans/<feature-slug>/` (or the spec at `docs/specs/<feature-slug>.md`), creating the directory if needed.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the ticket number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `docs/plans/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `docs/plans/<effort>/NN-<slug>.md`, numbered from `01`, with the question in the body and frontmatter `type: question`, `id: <effort>-NN`, `kind:` (`research`/`prototype`/`grilling`/`task`), `status:` (`ready-for-agent`/`claimed`/`resolved`), `depends_on: [ids]`.
- **Blocking**: the `depends_on` ids. A ticket is unblocked when every one of them is `resolved`.
- **Frontier**: `python3 scripts/plan.py next docs/plans/<effort>`, which returns the lowest-numbered unblocked `ready-for-agent` file.
- **Claim**: set `status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far section.
