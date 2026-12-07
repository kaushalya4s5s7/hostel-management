-- Tenant isolation, layer 2 (ADR-005) for tasks: RLS enabled AND forced, one `tenant_isolation`
-- policy. A task is never deleted (it is done or cancelled instead).
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tasks
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON tasks FROM app_rw;
