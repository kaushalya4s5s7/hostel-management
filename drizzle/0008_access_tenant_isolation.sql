-- Tenant isolation, layer 2 (ADR-005), for the access tables of identity-and-access-02.
-- Runs as `migrator`. Same shape as 0002: RLS enabled AND forced, one `tenant_isolation`
-- policy whose USING and WITH CHECK are the tenant predicate (tests/db/roles.test.ts).
-- Better Auth's tables and platform_roles are global (no org_id): a user may belong to
-- several organisations, and platform roles belong to no organisation.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON memberships
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE membership_properties ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE membership_properties FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON membership_properties
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invitations
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
