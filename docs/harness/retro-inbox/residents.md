# Retro inbox: residents track

## Entries

### R?: Docker went down mid-build and the commits were split afterwards
**What happened:** Docker Desktop's engine died under three parallel test runs, so the pre-commit hook (full suite, needs the DB) could not run for tickets 01 to 03 while work continued. The tree held three tickets and the commits had to be rebuilt per ticket.
**Fix that worked:** stage per-ticket versions of the few shared files with `git hash-object` + `git update-index --cacheinfo` (no working-tree change), then commit; the hook checks the index.
**Permanent fix proposed:** a tickets-in-flight check is not needed; instead builders should commit each ticket before starting the next, and `verify.sh` should print a clear "database down" line (retro R52/R53 cover the shared test DB).

### R?: A command without the test database variable used the shared database
**What happened:** the first `git commit` ran without `TEST_DATABASE_ADMIN_URL`, so the hook's suite used the shared `hostel_test` and collided with other builders (the coordinator's R52/R53).
**Fix:** every command that tests or commits starts with the export line; nothing more to add on the builder side.

### R?: A new audit-actor assumption broke an old assertion
**What happened:** `tests/db/demo.test.ts` asserts every audit row of the demo organisation has a null actor. Seeding demo residents through the services would have written rows by the demo owner. The test was not changed (never loosen tests); the seed uses direct inserts under `withTenant` instead.
**Lesson:** a seed that touches an organisation other tests assert on should check those tests first (`grep` the slug) before choosing services over inserts.
