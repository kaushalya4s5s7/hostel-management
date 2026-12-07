-- Expenses (spec dashboard-and-reports, ticket 03): what Drizzle can't express. Tenant isolation,
-- layer 2 (ADR-005: RLS enabled AND forced, one `tenant_isolation` policy), nothing is ever
-- deleted, and the database rule behind "expenses are voided, never edited" (A135).
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE expenses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON expenses
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON expenses FROM app_rw;
--> statement-breakpoint

-- An expense changes in three ways only: it is voided (who, when and why, once), its receipt is
-- attached (once, and not after a void), and purge replaces its free text with the placeholders
-- `Removed` and NULL (ADR-024), only in a transaction that set `app.purging` to `on` (the purge's). Amount, date, category, mode, property and who recorded it never
-- change; a correction is a void plus a new expense.
CREATE FUNCTION expenses_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  changeable text[] := ARRAY['voided_at', 'voided_by', 'void_reason', 'receipt_document_id',
                             'vendor', 'description'];
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'expenses are never deleted: void the expense instead (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - changeable) IS DISTINCT FROM (to_jsonb(OLD) - changeable) THEN
    RAISE EXCEPTION 'an expense never changes: void it and record a new one'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.vendor IS DISTINCT FROM OLD.vendor
     AND (NEW.vendor <> 'Removed' OR coalesce(current_setting('app.purging', true), '') <> 'on') THEN
    RAISE EXCEPTION 'an expense''s vendor never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.description IS DISTINCT FROM OLD.description
     AND (NEW.description IS NOT NULL OR coalesce(current_setting('app.purging', true), '') <> 'on') THEN
    RAISE EXCEPTION 'an expense''s description never changes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.voided_at IS NOT NULL
     AND (NEW.voided_at, NEW.voided_by, NEW.void_reason)
         IS DISTINCT FROM (OLD.voided_at, OLD.voided_by, OLD.void_reason) THEN
    RAISE EXCEPTION 'a void expense stays void' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.receipt_document_id IS NOT NULL
     AND NEW.receipt_document_id IS DISTINCT FROM OLD.receipt_document_id THEN
    RAISE EXCEPTION 'an expense''s receipt is set once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.receipt_document_id IS NULL AND NEW.receipt_document_id IS NOT NULL
     AND OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'a void expense takes no receipt' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expenses_immutable
  BEFORE UPDATE OR DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION expenses_immutable();
--> statement-breakpoint
CREATE TRIGGER expenses_no_truncate
  BEFORE TRUNCATE ON expenses
  FOR EACH STATEMENT EXECUTE FUNCTION expenses_immutable();
