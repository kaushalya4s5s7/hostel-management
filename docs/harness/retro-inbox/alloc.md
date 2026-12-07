# Retro inbox: allocation track

## Entries

(Numbered and moved to retro-log.md by the coordinator at merge.)

### R?: a failed exclusion-constraint insert aborts the whole transaction, so the error must be mapped outside it (allocation track)
- **Problem:** the two `stays` exclusion constraints decide who wins a race, but the failing
  INSERT aborts the Postgres transaction: nothing after it (a lookup, an audit row, a catch
  inside the callback) can run. A first draft tried to answer inside `withTenant`.
- **Permanent fix:** every allocation write catches the driver error **outside** `withTenant`
  and maps it by constraint name (`mapStayConflict`: `BED_UNAVAILABLE`, `RESIDENT_HAS_STAY`),
  and a same-key retry looks the first result up in a new transaction. The audit row is written
  after the insert, so a lost race leaves no audit row. Lock order is resident, beds (by id),
  property (shared), so concurrent writers serialise on rows instead of deadlocking on the
  exclusion index (tests race ten connections and two opposite transfers).

### R?: test helpers that create residents collide on the duplicate review (allocation track)
- **Problem:** `createResident` refuses a phone number already in the organisation
  (`POSSIBLE_DUPLICATE`), so a helper that made residents with a random or repeated phone
  failed intermittently.
- **Permanent fix:** `tests/support/allocation.ts` derives each phone from the file's
  counter (`9_100_000_000 + next()`) and each name carries it too; use `newResident(org)`
  instead of calling `createResident` with literals in new allocation tests.

### R?: an unused test variable fails `verify.sh --quick` and so the pre-commit hook (allocation track)
- **Problem:** ESLint runs with zero allowed warnings; a leftover `let p2` in a test file
  refused the commit of ticket 05 after the tests had passed.
- **Permanent fix:** run `scripts/verify.sh --quick` before `git commit` (as the ticket loop
  already says) rather than relying on the hook to report it; the hook output names the file.
