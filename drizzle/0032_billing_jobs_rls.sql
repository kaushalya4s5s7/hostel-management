-- Tenant isolation, layer 2 (ADR-005, ADR-B5) for jobs: RLS enabled AND forced, one
-- `tenant_isolation` policy. Jobs are tenant rows, so the runner claims them inside a
-- withTenant transaction and one organisation can never see or run another's.
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE jobs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON jobs
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
