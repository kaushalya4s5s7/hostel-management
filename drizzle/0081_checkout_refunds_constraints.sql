-- Refunds (spec checkout-and-settlement, ticket 05): what Drizzle can't express. Tenant isolation
-- (RLS enabled AND forced, one `tenant_isolation` policy) and a record that never changes: no
-- UPDATE, DELETE or TRUNCATE for `app_rw`, and a trigger that refuses them for anyone else too.
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE refunds FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON refunds
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON refunds FROM app_rw;
--> statement-breakpoint
CREATE FUNCTION refunds_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'a refund is never changed or deleted (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER refunds_immutable BEFORE UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION refunds_immutable();
