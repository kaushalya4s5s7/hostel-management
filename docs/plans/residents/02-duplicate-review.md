---
type: ticket
id: residents-02
feature: residents
status: ready-for-agent
spec: docs/specs/residents.md
depends_on: [residents-01]
acs: [AC3]
---

# 02 Duplicate review within the organisation (F4.4)

## Steps
- **Columns:** `name_normalized` (lower case, collapsed spaces, no diacritics) and the indexes
  doc 04 asks for: (org_id, phone_e164), (org_id, email), (org_id, name_normalized,
  id_doc_last4).
- **`createResident`:** returns `POSSIBLE_DUPLICATE` with candidates (id, name, masked phone,
  status) unless `confirmDuplicate`. Audit `resident.duplicate_confirmed` when the user goes
  ahead.
- **UI:** the create form shows the candidates, each with a link, and a "Create anyway"
  button.
- **Tests:** AC3, including an identical resident in another organisation that must not
  match.
