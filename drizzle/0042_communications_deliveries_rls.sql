-- Tenant isolation, layer 2 (ADR-005) for the email delivery log: RLS enabled AND forced, one
-- `tenant_isolation` policy. A delivery row is never deleted (it is the record of what was sent,
-- skipped or failed); its status and attempts are the only things that change.
ALTER TABLE email_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_deliveries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON email_deliveries
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON email_deliveries FROM app_rw;
