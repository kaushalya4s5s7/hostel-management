---
type: ticket
id: dashboard-and-reports-03
feature: dashboard-and-reports
status: ready-for-agent
spec: docs/specs/dashboard-and-reports.md
depends_on: []
acs: [AC9, AC10, AC11, AC12]
---

# 03 Expenses: record, void, receipt upload and download, list with total

Behaviour you can observe: an accountant records an expense for a property, attaches a receipt
photo or PDF, finds it in the Expenses list with a filtered total, opens the receipt, and voids
a wrong entry. Independent of tickets 01–02 (can run in parallel with them).

## Steps
- **Schema** (one generated migration `expenses`, one custom `expenses_rls`, next free numbers):
  - `expenses` exactly as the spec's Data section: composite FKs to `properties(id, org_id)`
    and `documents(id, org_id)`; checks on category, mode, `amount_paise between 1 and
    1000000000000`, void fields all-or-none; `UNIQUE(org_id, idempotency_key)`; index
    `(org_id, property_id, spent_on DESC, id)`;
  - custom SQL: RLS enabled and forced with the pinned `tenant_isolation` policy (copy
    `drizzle/0002_tenant_isolation.sql`); a trigger refusing DELETE and any UPDATE other than
    setting the void fields once and `receipt_document_id` once (copy billing's invoice
    immutability trigger shape); revoke DELETE/TRUNCATE from `app_rw`;
  - replace `documents_owner_type_valid` with `owner_type in ('resident', 'ticket',
    'expense')` (in the custom migration; schema.ts comment updated);
  - add `expenses` to `tests/db/migrations.test.ts`'s table list.
- **Module `src/server/expenses/`:**
  - `values.ts`: `EXPENSE_CATEGORY_VALUES`, `EXPENSE_MODE_VALUES`, labels;
  - `record.ts` (`recordExpense`, idempotent), `void.ts` (`voidExpense`), `receipts.ts`
    (`requestExpenseReceiptUpload`, `confirmExpenseReceiptUpload`,
    `authorizeExpenseReceiptDownload`), `queries.ts` (`listExpenses` with filters, 20 per page,
    and the non-void total; written in the count/page/rows shape of `src/server/reports` so
    ticket 04 can export it);
  - receipt rules: reuse the files module (`newStorageKey`, presign, `readHead`, magic-number
    check from `src/server/files/magic.ts`); types JPEG/PNG/WebP/PDF; `MAX_UPLOAD_BYTES`; read
    maintenance's `photos.ts` and follow its two-step pattern;
  - `export.ts`: the ADR-024 registry entry for `expenses` (`vendor`, `description` personal;
    purge anonymises vendor → `Removed`, description → null); append one line to
    `src/server/export/registry.ts`.
- **Audit:** append `expense.recorded`, `expense.voided`, `expense.receipt_attached` to
  `src/server/audit/actions.ts`; payloads without vendor, description or file name.
- **Route:** `src/app/api/expense-receipts/[documentId]/route.ts` (GET, Node.js runtime; 302 /
  one 404 body, as `ticket-photos`). Check that `/api/documents` and `/api/ticket-photos`
  already filter their owner type; if either would serve an `expense` document, fix it there.
- **Pages:** `src/app/o/[orgSlug]/expenses/page.tsx` (list, filters, total, `forbidden()`
  unless `report.finance`), `expenses/new` (form in rupees, idempotency key, inline errors) and
  the receipt upload and Void dialogs for `expense.manage`; actions in `expenses/actions.ts`.
  Nav: append "Expenses" (`report.finance`).
- **Tests:**
  - `tests/db/expenses.test.ts`: AC9 (fields, audit payload, idempotent retry, each validation
    case, archived → `INVALID_TRANSITION`, out of scope → `NOT_FOUND`); AC10 (void, void twice,
    and as `app_rw` the forbidden DELETE/UPDATEs fail); AC12 (filters, `from > to`, total
    excludes voided, scoped accountant).
  - `tests/db/expenses-receipts.test.ts`: AC11 with the local storage backend (types, size,
    mismatch, missing, second receipt, void expense, confirm twice; the route's 302 and every
    404 case; `/api/documents/:id` and `/api/ticket-photos/:id` → 404 for a receipt).

## Notes
- **Shared files touched:** `src/server/db/schema.ts` (append a `// dashboard-and-reports`
  block; the `documents` owner-type comment), `drizzle/` (two files), `src/server/audit/actions.ts`,
  `src/server/export/registry.ts` (one line), `src/components/shell/nav-items.ts` (+ test),
  `tests/db/migrations.test.ts`.
- Expenses never touch `src/server/ledger` (spec Interpretations).
- `recordExpense`'s doc 03 row changes (category list, mode, idempotency key); ticket 05 edits
  doc 03.
