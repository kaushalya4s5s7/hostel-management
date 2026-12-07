-- Tenant isolation, layer 2 (ADR-005) for `report_exports`: RLS enabled AND forced, one
-- `tenant_isolation` policy. An export's record is never deleted, so `app_rw` keeps SELECT,
-- INSERT and UPDATE only.
ALTER TABLE report_exports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE report_exports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON report_exports
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON report_exports FROM app_rw;
