-- Tenant isolation, layer 2 (ADR-005) for notification preferences: RLS enabled AND forced, one
-- `tenant_isolation` policy. A preference is upserted and never deleted: the audit rows are the
-- consent record, and the row is the current choice.
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON notification_preferences
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON notification_preferences FROM app_rw;
