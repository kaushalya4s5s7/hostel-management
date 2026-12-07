-- Tenant isolation, layer 2 (ADR-005) for `org_exports`: RLS enabled AND forced, one
-- `tenant_isolation` policy. An export's record is never deleted (purge marks it `purged`), so
-- `app_rw` keeps SELECT, INSERT and UPDATE only.
ALTER TABLE org_exports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE org_exports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON org_exports
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON org_exports FROM app_rw;
