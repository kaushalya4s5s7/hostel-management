-- Tenant isolation, layer 2 (ADR-005) for the support tables: RLS enabled AND forced, one
-- `tenant_isolation` policy each.
ALTER TABLE support_cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE support_cases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON support_cases
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE support_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE support_messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON support_messages
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE support_access_grants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON support_access_grants
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint

-- getCtx() finds an operator's active grant for the organisation in its membership query,
-- through withUser(): an operator may read their own grants (read-only, only while no
-- organisation is set; same shape as memberships' own_memberships policy).
CREATE POLICY own_memberships ON support_access_grants
  FOR SELECT
  USING (app_current_org() IS NULL AND operator_user_id = app_current_user());
