-- A user may read their own memberships across organisations (identity-and-access-04, ADR-005
-- amendment). Runs as `migrator`.
--
-- The organisation picker, the post-sign-in landing, getCtx() and the password policy need
-- "which organisations and roles does this user have?", which tenant_isolation answers only one
-- organisation at a time. Instead of bypassing RLS, a second, read-only policy admits the rows
-- whose user_id is the user set by withUser() (`app.user_id`, transaction-local, like
-- `app.org_id`). It applies only while no organisation is set, so inside a withTenant()
-- transaction it is inert and the tenant boundary is exactly as before. It never admits a
-- write: FOR SELECT, and withUser() transactions are READ ONLY.

-- The user set by withUser() for the current transaction; '' after it ends → NULL → no rows.
CREATE FUNCTION public.app_current_user() RETURNS pg_catalog.text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.user_id', true), '') $$;
--> statement-breakpoint
CREATE POLICY own_memberships ON memberships
  FOR SELECT
  USING (app_current_org() IS NULL AND user_id = app_current_user());
--> statement-breakpoint
CREATE POLICY own_memberships ON membership_properties
  FOR SELECT
  USING (
    app_current_org() IS NULL
    AND EXISTS (
      SELECT 1 FROM memberships m
       WHERE m.id = membership_properties.membership_id
         AND m.org_id = membership_properties.org_id
         AND m.user_id = app_current_user()
    )
  );
