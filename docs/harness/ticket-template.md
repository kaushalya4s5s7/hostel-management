---
type: ticket
id: <slug>-NN               # folder name + two-digit number, e.g. call-limit-02
feature: <slug>
status: ready-for-agent     # needs-triage | needs-info | ready-for-agent | ready-for-human
                            # | claimed | blocked | resolved | wontfix
spec: docs/specs/<slug>.md
depends_on: []              # ticket ids, e.g. [foundation-01]
acs: []                     # the spec's AC ids this ticket satisfies, e.g. [AC1, AC2]
---

# NN <short title>

One vertical slice that fits in one context: what changes, end to end, and how it is tested.

## Steps
- <behaviour 1, observable over HTTP or in a unit test>
- <behaviour 2>

## Notes
<constraints, files likely touched, links to ADRs>
