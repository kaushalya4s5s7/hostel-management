# Plans

One folder per feature, `<feature>/`, holding tickets `NN-<slug>.md` (from
`docs/harness/ticket-template.md`, YAML frontmatter: id, status, spec, depends_on, acs) and a
progress.md handoff log. `python3 scripts/plan.py next docs/plans/<feature>` picks the next
ticket.
