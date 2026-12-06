-- Tenant isolation, layer 2 (ADR-005). Runs as `migrator`, which owns every table.

-- app_rw gets DML on every table migrator creates from now on, and on the ones that exist.
-- Append-only tables revoke UPDATE/DELETE in their own migration.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_rw;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_rw;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_rw;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_rw;
--> statement-breakpoint

-- The tenant predicate: the organisation set by withTenant() for the current transaction.
-- After a transaction-local set_config ends, current_setting(..., true) returns '' (not NULL)
-- on that connection, so nullif keeps the cast from failing: no setting → NULL → no rows.
CREATE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint

-- Every table with org_id: RLS enabled AND forced (applies to the owner too), one policy.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_log
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
