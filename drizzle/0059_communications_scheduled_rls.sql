-- Tenant isolation, layer 2 (ADR-005) for scheduled announcements, then immutability of what was
-- scheduled: the text, audience and time never change (cancel and schedule again), only the
-- status columns do (plus title and body, which only the purge after closure may overwrite, with
-- exactly 'Removed' and only while `app.purging` is on, which only the purge sets), and a row is
-- never deleted.
ALTER TABLE scheduled_announcements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE scheduled_announcements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON scheduled_announcements
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON scheduled_announcements FROM app_rw;
--> statement-breakpoint
GRANT UPDATE (status, failure_code, announcement_id, cancelled_by_user_id, cancelled_at, updated_at,
              title, body)
  ON scheduled_announcements TO app_rw;
--> statement-breakpoint
CREATE FUNCTION scheduled_announcements_text_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF (NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body)
     AND NOT (coalesce(current_setting('app.purging', true), '') = 'on'
              AND NEW.title = 'Removed' AND NEW.body = 'Removed') THEN
    RAISE EXCEPTION 'a scheduled announcement''s text never changes: cancel it and schedule again'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER scheduled_announcements_text_guard
  BEFORE UPDATE ON scheduled_announcements
  FOR EACH ROW EXECUTE FUNCTION scheduled_announcements_text_guard();
