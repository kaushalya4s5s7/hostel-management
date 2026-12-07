-- Payments core (spec payments-and-ledger, ticket 01): tenant isolation (RLS enabled AND forced,
-- one `tenant_isolation` policy per table) and the database rules behind invariants 2 and 4:
-- a payment changes only through its state machine and set-once fields, nothing here is ever
-- deleted, an allocation is released once and never rewritten.
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON payments
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE payment_allocations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE payment_allocations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON payment_allocations
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE receipt_sequences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE receipt_sequences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON receipt_sequences
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint

-- Nothing is ever deleted.
REVOKE DELETE, TRUNCATE ON payments FROM app_rw;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payment_allocations FROM app_rw;
--> statement-breakpoint

-- A payment changes only in its status (the state machine below), `failure_code` and fields that
-- are set once (null to a value): the receipt number and snapshot, the ledger transaction, the
-- provider ids and checkout URL, `received_on`, the review and reversal fields and the PDF
-- markers. The proof status moves only from pending. Amount, resident, property and method never
-- change.
CREATE FUNCTION payments_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  changeable text[] := ARRAY['status', 'failure_code', 'proof_status', 'received_on',
    'provider_order_id', 'provider_payment_id', 'checkout_url', 'review_note', 'reviewed_by',
    'reviewed_at', 'receipt_number', 'snapshot', 'ledger_transaction_id', 'reversed_at',
    'reversed_by', 'reverse_reason', 'pdf_stored_at', 'reversed_pdf_stored_at'];
  once text[] := ARRAY['received_on', 'provider_order_id', 'provider_payment_id', 'checkout_url',
    'review_note', 'reviewed_by', 'reviewed_at', 'receipt_number', 'snapshot',
    'ledger_transaction_id', 'reversed_at', 'reversed_by', 'reverse_reason', 'pdf_stored_at',
    'reversed_pdf_stored_at'];
  col text;
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payments are never deleted (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - changeable) IS DISTINCT FROM (to_jsonb(OLD) - changeable) THEN
    RAISE EXCEPTION 'a payment never changes: only its status and set-once fields do'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOREACH col IN ARRAY once LOOP
    IF (to_jsonb(OLD) -> col) <> 'null'::jsonb
       AND (to_jsonb(NEW) -> col) IS DISTINCT FROM (to_jsonb(OLD) -> col) THEN
      RAISE EXCEPTION 'payment field % is set once', col USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('succeeded', 'failed'))
         OR (OLD.status = 'failed' AND NEW.status = 'succeeded')
         OR (OLD.status = 'succeeded' AND NEW.status = 'reversed')) THEN
      RAISE EXCEPTION 'a payment cannot go from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'reversed' AND (NEW.reversed_at IS NULL OR NEW.reverse_reason IS NULL) THEN
      RAISE EXCEPTION 'a reversal needs when and why' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.proof_status IS DISTINCT FROM OLD.proof_status AND OLD.proof_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'a reviewed proof stays as decided' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payments_immutable_row
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_immutable();
--> statement-breakpoint
CREATE TRIGGER payments_no_truncate
  BEFORE TRUNCATE ON payments
  FOR EACH STATEMENT EXECUTE FUNCTION payments_immutable();
--> statement-breakpoint

-- An allocation changes only by being released, once (who, when, why).
CREATE FUNCTION payment_allocations_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  changeable text[] := ARRAY['released_at', 'released_by', 'release_reason'];
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'allocations are never deleted (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - changeable) IS DISTINCT FROM (to_jsonb(OLD) - changeable) THEN
    RAISE EXCEPTION 'an allocation never changes: release it instead'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'an allocation is released once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payment_allocations_immutable_row
  BEFORE UPDATE OR DELETE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION payment_allocations_immutable();
--> statement-breakpoint
CREATE TRIGGER payment_allocations_no_truncate
  BEFORE TRUNCATE ON payment_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION payment_allocations_immutable();
