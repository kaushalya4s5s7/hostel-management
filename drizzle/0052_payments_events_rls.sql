-- Payment events (spec payments-and-ledger, ticket 03): tenant isolation (RLS enabled AND
-- forced, one `tenant_isolation` policy) and an append-only log: no UPDATE, DELETE or TRUNCATE
-- for the application role, and triggers that refuse them for anyone else.
ALTER TABLE payment_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE payment_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON payment_events
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON payment_events FROM app_rw;
--> statement-breakpoint
CREATE TRIGGER payment_events_no_update_delete
  BEFORE UPDATE OR DELETE ON payment_events
  FOR EACH ROW EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint
CREATE TRIGGER payment_events_no_truncate
  BEFORE TRUNCATE ON payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only();
