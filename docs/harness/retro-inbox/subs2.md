# Retro inbox: subscriptions part 2 track

## Entries

### R?: a builder cannot commit `src/server/env.test.ts` while it adds env keys
- **Problem:** the wave rule says new env keys go into `env.ts` and the `env.test.ts` defaults,
  and builders never touch `.env.example`. But `env.test.ts` also holds the test "`.env.example`
  lists exactly the variables the code reads". The pre-commit hook on `wt/*` runs every staged
  test file, so staging the updated `env.test.ts` is refused until `.env.example` has the keys,
  which the builder may not write.
- **How it was tackled:** the `env.test.ts` change (the defaults object) was kept out of the
  commits (unstaged, in the worktree) and its exact diff is in the final report. Everything
  else stayed green.
- **Permanent fix:** pending the coordinator: either let the builder append `.env.example`
  (names only, no values), or move the defaults test and the `.env.example` test into separate
  files so a builder can commit the first without the second.

### R?: a resident's portal reads asked for a write permission
- **Problem:** `getOwnResident` and `ownResidentId` authorized `resident.manage`, a write, so a
  read-only (and now a closed) organisation answered `ORG_READ_ONLY` to the resident's own
  portal home and profile. Part 1's read-only sweep tested staff writes only, so no test saw it.
- **How it was tackled:** both reads now ask for `resident.view` (a read); the closed-organisation
  test (`tests/db/closure.test.ts`) reads the resident's own record after closure.
- **Permanent fix:** the read-only sweep should also call each portal read as a resident of a
  read-only organisation. A read that calls `authorize()` with a write permission is a bug.

### R?: a support context cannot see the subscription it reads under
- **Problem:** the context query reads `subscriptions` through `withUser`, whose own-row policy
  admits only organisations the user is a member of. A support operator is not a member, so the
  subscription is always `null` for them and their context reads as `read_only` whatever the
  organisation's real status. A check on the stored status inside that query (the closed check)
  could never fire.
- **How it was tackled:** the support path reads the status once more inside the organisation's
  own tenant (`withTenant`), only for that rare context. A test inserts an unrevoked grant into a
  closed organisation and expects a 404.
- **Permanent fix:** a status check that must hold for every kind of context needs a test with
  each kind of context, not only members.

### R?: `drizzle-kit generate` numbers by the journal's last index, not by the reserved range
- **Problem:** the first generated migration was `0031`; renaming it to `0045` (reserved range)
  made the next generated one `0046`, which happened to be the next reserved number, but the
  journal now has a gap (30 then 45) that the coordinator must keep consistent when other
  tracks' migrations land.
- **How it was tackled:** each file, snapshot and journal `idx`/`tag` was renamed with a small
  script right after generating; `scripts/db/check-drift.sh` stayed green.
- **Permanent fix:** none needed for one track; the coordinator re-checks idx/tag and the `when`
  order of the merged journal at each merge.
