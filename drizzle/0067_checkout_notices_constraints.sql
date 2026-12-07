-- Checkout notices (spec checkout-and-settlement, ticket 01): what Drizzle can't express. The
-- foreign key to the stay, tenant isolation (RLS enabled AND forced, one `tenant_isolation`
-- policy), no deletes, and "the original notice is preserved" (F10.3): the submission facts and
-- the `original` snapshot never change; only status (active to withdrawn or completed), the
-- withdrawal fields and `completed_at` do, and never backwards.
ALTER TABLE notices ADD CONSTRAINT notices_stay_fk
  FOREIGN KEY (stay_id, org_id) REFERENCES stays (id, org_id);
--> statement-breakpoint
ALTER TABLE notices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON notices
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON notices FROM app_rw;
--> statement-breakpoint
CREATE FUNCTION notices_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  changeable text[] := ARRAY['status', 'withdrawn_at', 'withdrawn_by', 'withdrawal_reason',
                             'completed_at'];
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'notices are never deleted (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - changeable) IS DISTINCT FROM (to_jsonb(OLD) - changeable) THEN
    RAISE EXCEPTION 'a notice''s original never changes: withdraw it and give a new one'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'active' THEN
      RAISE EXCEPTION 'a % notice stays %', OLD.status, OLD.status
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'completed' AND NEW.completed_at IS NULL THEN
      RAISE EXCEPTION 'a completed notice needs its completion time'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (NEW.withdrawn_at, NEW.withdrawn_by, NEW.withdrawal_reason, NEW.completed_at)
        IS DISTINCT FROM
        (OLD.withdrawn_at, OLD.withdrawn_by, OLD.withdrawal_reason, OLD.completed_at) THEN
    RAISE EXCEPTION 'the withdrawal and completion fields change only with the status'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER notices_immutable BEFORE UPDATE OR DELETE ON notices
  FOR EACH ROW EXECUTE FUNCTION notices_immutable();
