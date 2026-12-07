-- Billing corrections (spec billing, billing-05): tenant isolation (RLS enabled AND forced, one
-- `tenant_isolation` policy), corrections are never deleted, and the late-fee rule: at most one
-- live late-fee adjustment per invoice, held by the database (a void one frees the slot).
ALTER TABLE invoice_corrections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invoice_corrections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invoice_corrections
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON invoice_corrections FROM app_rw;
--> statement-breakpoint
CREATE UNIQUE INDEX invoices_late_fee_key ON invoices (adjusts_invoice_id)
  WHERE adjustment_reason = 'late_fee' AND status <> 'void';
