---
type: ticket
id: residents-04
feature: residents
status: ready-for-agent
spec: docs/specs/residents.md
depends_on: [residents-03]
acs: [AC7, AC8]
---

# 04 Resumable resident invitation and self-onboarding (F4.3)

## Steps
- **`inviteResident`:** `resident.manage`; `NO_CONTACT` without an email. Reuse the
  staff-invitation machinery (`invitations` table, `role = resident`, token hash, expiry,
  re-send replaces the link), with a link from the invitation to the resident. A new mail
  template.
- **Acceptance (`/invite/[token]`):** a resident invitation creates or links the account and
  the `resident` membership, and sets `residents.user_id`. It is idempotent under concurrency
  (the claim by conditional update, as in ticket identity-and-access-07). Then it goes to
  `/portal/onboarding`.
- **`completeOnboarding` step saves:**
  - details (limited fields), documents (through ticket 03's upload), and the rules
    acknowledgement;
  - `onboarding_status` invited → in_progress → submitted;
  - resume at the first unfinished step.
- **Portal pages:** `/portal/onboarding` (three-step wizard), and `/portal/profile` shows the
  resident's own record.
- **Tests:** AC7 (double, concurrent and refresh acceptance → one of each) and AC8 (resume,
  another resident's id → `NOT_FOUND`).
