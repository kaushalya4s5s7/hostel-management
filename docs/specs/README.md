# Specs

One file per feature, `<feature>.md`, written from `docs/harness/spec-template.md`: what and
why, numbered acceptance criteria (AC1…), edge cases. Frozen once `status: approved`.
`scripts/plan.py validate` checks the frontmatter and that tickets cover every AC.
