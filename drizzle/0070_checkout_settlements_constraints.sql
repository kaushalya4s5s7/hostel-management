-- Settlements (spec checkout-and-settlement, ticket 03): what Drizzle can't express. The foreign
-- key to the stay, tenant isolation (RLS enabled AND forced, one `tenant_isolation` policy per
-- table), no deletes, forward-only status changes, set-once figures and approval fields (written
-- at approval, ticket 04), and deductions that change only while the settlement is editable.
ALTER TABLE settlements ADD CONSTRAINT settlements_stay_fk
  FOREIGN KEY (stay_id, org_id) REFERENCES stays (id, org_id);
--> statement-breakpoint
ALTER TABLE settlements ADD CONSTRAINT settlements_figures_complete CHECK (
  status NOT IN ('approved', 'closed', 'refunded')
  OR (deposit_held_paise IS NOT NULL AND deductions_paise IS NOT NULL
      AND dues_offset_paise IS NOT NULL AND credit_due_paise IS NOT NULL
      AND refundable_paise IS NOT NULL AND remaining_dues_paise IS NOT NULL
      AND approved_by IS NOT NULL AND approved_at IS NOT NULL));
--> statement-breakpoint
ALTER TABLE settlements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE settlements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON settlements
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE settlement_deductions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE settlement_deductions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON settlement_deductions
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON settlements FROM app_rw;
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON settlement_deductions FROM app_rw;
--> statement-breakpoint
CREATE FUNCTION settlements_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  frozen text[] := ARRAY['status', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'settlements are never deleted (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Once approved, only the move to refunded is left.
  IF OLD.status IN ('approved', 'closed', 'refunded', 'cancelled')
     AND (to_jsonb(NEW) - frozen) IS DISTINCT FROM (to_jsonb(OLD) - frozen) THEN
    RAISE EXCEPTION 'a % settlement no longer changes', OLD.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The figures and the approval are written once.
  IF (OLD.deposit_held_paise IS NOT NULL AND NEW.deposit_held_paise IS DISTINCT FROM OLD.deposit_held_paise)
     OR (OLD.deductions_paise IS NOT NULL AND NEW.deductions_paise IS DISTINCT FROM OLD.deductions_paise)
     OR (OLD.dues_offset_paise IS NOT NULL AND NEW.dues_offset_paise IS DISTINCT FROM OLD.dues_offset_paise)
     OR (OLD.credit_due_paise IS NOT NULL AND NEW.credit_due_paise IS DISTINCT FROM OLD.credit_due_paise)
     OR (OLD.refundable_paise IS NOT NULL AND NEW.refundable_paise IS DISTINCT FROM OLD.refundable_paise)
     OR (OLD.remaining_dues_paise IS NOT NULL AND NEW.remaining_dues_paise IS DISTINCT FROM OLD.remaining_dues_paise)
     OR (OLD.approved_by IS NOT NULL AND NEW.approved_by IS DISTINCT FROM OLD.approved_by)
     OR (OLD.approved_at IS NOT NULL AND NEW.approved_at IS DISTINCT FROM OLD.approved_at)
     OR (OLD.ledger_transaction_id IS NOT NULL
         AND NEW.ledger_transaction_id IS DISTINCT FROM OLD.ledger_transaction_id) THEN
    RAISE EXCEPTION 'a settlement''s figures and approval are written once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('pending_approval', 'cancelled'))
    OR (OLD.status = 'pending_approval' AND NEW.status IN ('disputed', 'returned', 'approved', 'closed'))
    OR (OLD.status = 'disputed' AND NEW.status IN ('draft', 'returned'))
    OR (OLD.status = 'returned' AND NEW.status IN ('draft', 'pending_approval', 'cancelled'))
    OR (OLD.status = 'approved' AND NEW.status = 'refunded')
  ) THEN
    RAISE EXCEPTION 'a settlement can''t go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER settlements_guard BEFORE UPDATE OR DELETE ON settlements
  FOR EACH ROW EXECUTE FUNCTION settlements_guard();
--> statement-breakpoint
CREATE FUNCTION settlement_deductions_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  parent text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'a deduction is never updated: replace the draft''s deductions'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO parent FROM public.settlements WHERE id = OLD.settlement_id;
  ELSE
    SELECT status INTO parent FROM public.settlements WHERE id = NEW.settlement_id;
  END IF;
  IF parent IS NULL OR parent NOT IN ('draft', 'returned', 'disputed') THEN
    RAISE EXCEPTION 'the deductions of a % settlement are frozen', coalesce(parent, 'missing')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER settlement_deductions_guard BEFORE INSERT OR UPDATE OR DELETE ON settlement_deductions
  FOR EACH ROW EXECUTE FUNCTION settlement_deductions_guard();
