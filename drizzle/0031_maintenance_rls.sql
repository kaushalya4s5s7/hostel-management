-- Tenant isolation, layer 2 (ADR-005): RLS enabled AND forced, one `tenant_isolation` policy per
-- table. Then the immutability of closure history (F12.2, spec maintenance): ticket events are
-- append-only, like audit_log (0003, 0005), and a ticket is never deleted.
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tickets FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tickets
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE ticket_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ticket_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ticket_events
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint

-- A ticket is never deleted.
REVOKE DELETE, TRUNCATE ON tickets FROM app_rw;
--> statement-breakpoint

-- The app may only add and read timeline entries, and not choose `id` or `created_at`: the
-- database assigns both (an explicit created_at would backdate history).
REVOKE UPDATE, DELETE, TRUNCATE ON ticket_events FROM app_rw;
--> statement-breakpoint
REVOKE INSERT ON ticket_events FROM app_rw;
--> statement-breakpoint
GRANT INSERT (org_id, ticket_id, type, from_status, to_status, note, actor_user_id, actor_role)
  ON ticket_events TO app_rw;
--> statement-breakpoint

-- And nobody, the owner included, can rewrite the timeline through normal SQL.
CREATE FUNCTION ticket_events_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'ticket_events is append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER ticket_events_no_update_delete
  BEFORE UPDATE OR DELETE ON ticket_events
  FOR EACH ROW EXECUTE FUNCTION ticket_events_append_only();
--> statement-breakpoint
CREATE TRIGGER ticket_events_no_truncate
  BEFORE TRUNCATE ON ticket_events
  FOR EACH STATEMENT EXECUTE FUNCTION ticket_events_append_only();
