---
description: Implement exactly one ticket from a plan folder (used by /feature subagents and scripts/loop.sh).
argument-hint: <docs/plans/feature-slug>
---

Plan directory: $ARGUMENTS

1. Orient yourself (don't trust memory): `pwd`, read `AGENTS.md`, `$ARGUMENTS/progress.md`,
   and `git log --oneline -15`.
2. Pick the ticket: run `python3 scripts/plan.py next $ARGUMENTS`. It prints the first
   `status: ready-for-agent` ticket whose `depends_on` are all resolved. If it prints nothing,
   stop and report that no ticket is ready.
3. Claim it: set `status: claimed` in that ticket's frontmatter and save before any other work.
4. Read the ticket's `spec:` file and the ACs listed in its `acs:`. Read the nearest `AGENTS.md`
   for every folder you will touch.
5. Run `scripts/verify.sh`. If it exits 3, run `scripts/init.sh`. If it is RED before you start,
   fix that first and commit it separately.
6. TDD: write failing tests for those ACs (`// ACn` comment on each test), confirm they fail,
   implement, confirm they pass. Follow ARCHITECTURE.md's layer rules. Before writing
   Next.js code, read the relevant guide in `node_modules/next/dist/docs/`.
7. Run `scripts/verify.sh` until it is GREEN (it also runs `plan.py validate`). Never skip,
   delete or loosen tests to get there.
8. Set this ticket's `status: resolved`. Change no other ticket.
9. Append to `$ARGUMENTS/progress.md`: date, ticket id, what changed, decisions, gotchas for the
   next session. Any problem you hit also goes in `docs/harness/retro-log.md`.
10. Commit on verify's own exit code: `git add -A && git commit -m "<ticket id>: <summary>"`.
11. Stop. Do not start the next ticket.

If you are stuck after 2 real attempts: set `status: blocked`, write what you tried and why it
failed under a `## Blocked` heading in the ticket, update progress.md, commit, and stop.
