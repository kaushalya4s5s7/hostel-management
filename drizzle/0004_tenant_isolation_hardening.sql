-- Hardening from the review of foundation-06 (ADR-005). Runs as `migrator`.

-- Sequences: app_rw needs nextval (USAGE) but not their values: last_value of a shared
-- sequence would reveal how many rows all organisations have together.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON SEQUENCES FROM app_rw;
--> statement-breakpoint
REVOKE SELECT ON ALL SEQUENCES IN SCHEMA public FROM app_rw;
--> statement-breakpoint

-- The tenant predicate with fully qualified names, so a session can't shadow current_setting
-- or the uuid type (NULLIF is syntax, not a function). Kept as a single SQL statement without a SET
-- clause so the planner can still inline it into RLS policies.
CREATE OR REPLACE FUNCTION public.app_current_org() RETURNS pg_catalog.uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.org_id', true), '')::pg_catalog.uuid $$;
