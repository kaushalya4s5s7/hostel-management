-- Tenant isolation, layer 2 (ADR-005): RLS enabled AND forced, one `tenant_isolation` policy.
ALTER TABLE residents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE residents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON residents
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON documents
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
