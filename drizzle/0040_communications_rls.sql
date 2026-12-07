-- Tenant isolation, layer 2 (ADR-005) for announcements, their properties and notifications:
-- RLS enabled AND forced, one `tenant_isolation` policy each. Then immutability (spec
-- communications): a published announcement and its addressing are never edited or deleted
-- (a correction is a new announcement), and a notification only ever changes `read_at`.
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE announcements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON announcements
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE announcement_properties ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE announcement_properties FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON announcement_properties
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON notifications
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint

REVOKE UPDATE, DELETE, TRUNCATE ON announcements FROM app_rw;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON announcement_properties FROM app_rw;
--> statement-breakpoint

-- A notification is never deleted, and the reading position is the only thing that changes.
REVOKE UPDATE, DELETE, TRUNCATE ON notifications FROM app_rw;
--> statement-breakpoint
GRANT UPDATE (read_at) ON notifications TO app_rw;
