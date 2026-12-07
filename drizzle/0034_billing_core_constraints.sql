-- Billing core (spec billing, billing-02): what Drizzle can't express. Foreign keys to stays,
-- tenant isolation (RLS enabled AND forced, one `tenant_isolation` policy per table), and the
-- database rules behind invariants 2 and 3: an issued invoice never changes, its lines are
-- append-only and sum to its total, and the ledger is append-only with every transaction
-- summing to zero.

-- A row can't point across tenants: invoices and their lines reference a stay of the same
-- organisation (stays has no (id, org_id) key yet).
ALTER TABLE stays ADD CONSTRAINT stays_id_org_key UNIQUE (id, org_id);
--> statement-breakpoint
ALTER TABLE invoices ADD CONSTRAINT invoices_stay_fk
  FOREIGN KEY (stay_id, org_id) REFERENCES stays (id, org_id);
--> statement-breakpoint
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_stay_fk
  FOREIGN KEY (stay_id, org_id) REFERENCES stays (id, org_id);
--> statement-breakpoint

-- Tenant isolation, layer 2 (ADR-005).
ALTER TABLE billing_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE billing_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON billing_settings
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE cycle_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cycle_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON cycle_runs
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE invoice_sequences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invoice_sequences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invoice_sequences
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invoices
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE invoice_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invoice_lines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invoice_lines
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE ledger_transactions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_transactions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ledger_transactions
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ledger_entries
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint

-- Nothing here is ever deleted; lines and the ledger are never updated either.
REVOKE DELETE, TRUNCATE ON cycle_runs FROM app_rw;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON invoices FROM app_rw;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON invoice_lines FROM app_rw;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON ledger_transactions FROM app_rw;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON ledger_entries FROM app_rw;
--> statement-breakpoint

-- Invariant 3, "an issued invoice never changes": only the void fields (status → void with who,
-- when and why), feature 6's paid statuses and the set-once PDF markers may change. Nobody, the
-- owner included, can rewrite an invoice through normal SQL.
CREATE FUNCTION invoices_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  changeable text[] := ARRAY['status', 'voided_at', 'voided_by', 'void_reason',
                             'pdf_stored_at', 'void_pdf_stored_at'];
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'invoices are never deleted (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - changeable) IS DISTINCT FROM (to_jsonb(OLD) - changeable) THEN
    RAISE EXCEPTION 'an issued invoice never changes: issue an adjustment instead'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'void' THEN
      RAISE EXCEPTION 'a void invoice stays void' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'void' THEN
      IF NEW.voided_at IS NULL OR NEW.voided_by IS NULL OR NEW.void_reason IS NULL THEN
        RAISE EXCEPTION 'a void needs who, when and why' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF (NEW.voided_at, NEW.voided_by, NEW.void_reason)
          IS DISTINCT FROM (OLD.voided_at, OLD.voided_by, OLD.void_reason) THEN
      RAISE EXCEPTION 'the void fields change only with a void'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF (NEW.voided_at, NEW.voided_by, NEW.void_reason)
        IS DISTINCT FROM (OLD.voided_at, OLD.voided_by, OLD.void_reason) THEN
    RAISE EXCEPTION 'the void fields change only with a void'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.pdf_stored_at IS NOT NULL AND NEW.pdf_stored_at IS DISTINCT FROM OLD.pdf_stored_at THEN
    RAISE EXCEPTION 'the PDF marker is set once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.void_pdf_stored_at IS NOT NULL
     AND NEW.void_pdf_stored_at IS DISTINCT FROM OLD.void_pdf_stored_at THEN
    RAISE EXCEPTION 'the PDF marker is set once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER invoices_immutable_row
  BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION invoices_immutable();
--> statement-breakpoint
CREATE TRIGGER invoices_no_truncate
  BEFORE TRUNCATE ON invoices
  FOR EACH STATEMENT EXECUTE FUNCTION invoices_immutable();
--> statement-breakpoint

-- Lines and the ledger are append-only, beyond the revoked privileges.
CREATE FUNCTION billing_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER invoice_lines_no_update_delete
  BEFORE UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint
CREATE TRIGGER invoice_lines_no_truncate
  BEFORE TRUNCATE ON invoice_lines
  FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_no_update_delete
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_no_truncate
  BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION billing_append_only();
--> statement-breakpoint

-- At commit, an invoice's lines sum to its total: checked when an invoice is inserted and when a
-- line is, so a line added later to a committed invoice fails (invariant 3).
CREATE FUNCTION invoice_lines_sum_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_invoice uuid;
  v_total bigint;
  v_sum bigint;
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN
    v_invoice := NEW.id;
  ELSE
    v_invoice := NEW.invoice_id;
  END IF;
  SELECT total_paise INTO v_total FROM public.invoices WHERE id = v_invoice;
  SELECT COALESCE(SUM(amount_paise), 0) INTO v_sum
    FROM public.invoice_lines WHERE invoice_id = v_invoice;
  IF v_total IS DISTINCT FROM v_sum THEN
    RAISE EXCEPTION 'the lines of invoice % sum to % but its total is %', v_invoice, v_sum, v_total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoices_lines_sum
  AFTER INSERT ON invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION invoice_lines_sum_check();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoice_lines_sum
  AFTER INSERT ON invoice_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION invoice_lines_sum_check();
--> statement-breakpoint

-- Invariant 2 (ADR-006): at commit, every ledger transaction's entries sum to zero.
CREATE FUNCTION ledger_entries_zero_sum_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_sum bigint;
BEGIN
  SELECT COALESCE(SUM(amount_paise), 0) INTO v_sum
    FROM public.ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF v_sum <> 0 THEN
    RAISE EXCEPTION 'the entries of ledger transaction % sum to %, not zero', NEW.transaction_id, v_sum
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_zero_sum
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_entries_zero_sum_check();
