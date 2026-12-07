# Retro inbox: communications track

## Entries

### R?: A new env key can't be committed by a builder: `.env.example` is denied, and the hook runs the whole staged `env.test.ts`
- **Problem:** `env.test.ts` asserts `.env.example` lists exactly the schema's keys, and its
  defaults test lists every default. A builder may not edit `.env.example` (deny rule), and the
  `wt/*` pre-commit hook runs every staged test file in full, so staging the `env.test.ts`
  defaults edit makes the commit refuse.
- **Workaround used:** the `env.ts` change is committed; the `env.test.ts` defaults edit stays
  unstaged and is listed in the final report with the keys, for the coordinator to commit
  together with `.env.example` at merge.
- **Permanent fix (proposed):** let the coordinator pre-add reserved env keys to `.env.example`
  when it reserves a track's slots, or let the hook skip the `.env.example` describe on `wt/*`.
