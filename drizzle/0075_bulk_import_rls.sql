-- Tenant isolation, layer 2 (ADR-005) for the import tables: RLS enabled AND forced, one
-- `tenant_isolation` policy each. Batches and rows are never deleted by the app (a cancelled
-- batch keeps its record; the purge anonymises the raw values), so `app_rw` loses DELETE.
ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE import_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON import_batches
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON import_batches FROM app_rw;
--> statement-breakpoint
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON import_rows
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON import_rows FROM app_rw;
