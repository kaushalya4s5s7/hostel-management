-- Billing charges (spec billing, billing-04): tenant isolation (RLS enabled AND forced, one
-- `tenant_isolation` policy per table), the line-to-charge foreign key that needed the table, and
-- nothing is ever deleted: a charge ends, a template is archived.
ALTER TABLE charge_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE charge_templates FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON charge_templates
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE stay_charges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE stay_charges FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON stay_charges
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON charge_templates FROM app_rw;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON stay_charges FROM app_rw;
--> statement-breakpoint

-- An invoice line that came from a recurring charge points at it, inside the same organisation.
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_stay_charge_fk
  FOREIGN KEY (stay_charge_id, org_id) REFERENCES stay_charges (id, org_id);
