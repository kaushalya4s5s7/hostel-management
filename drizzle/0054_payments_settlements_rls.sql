-- Provider settlements (spec payments-and-ledger, ticket 05): tenant isolation (RLS enabled AND
-- forced, one `tenant_isolation` policy), never deleted, and the match fields (payment, who, when,
-- the fee's ledger transaction) are set once: nothing else about a stored row ever changes.
ALTER TABLE provider_settlements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE provider_settlements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON provider_settlements
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON provider_settlements FROM app_rw;
--> statement-breakpoint
CREATE FUNCTION provider_settlements_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  changeable text[] := ARRAY['matched_payment_id', 'matched_by', 'matched_at', 'fee_transaction_id'];
  col text;
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'settlements are never deleted (% refused)', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - changeable) IS DISTINCT FROM (to_jsonb(OLD) - changeable) THEN
    RAISE EXCEPTION 'a provider settlement never changes: only its match is set'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOREACH col IN ARRAY changeable LOOP
    IF (to_jsonb(OLD) -> col) <> 'null'::jsonb
       AND (to_jsonb(NEW) -> col) IS DISTINCT FROM (to_jsonb(OLD) -> col) THEN
      RAISE EXCEPTION 'settlement field % is set once', col USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER provider_settlements_immutable_row
  BEFORE UPDATE OR DELETE ON provider_settlements
  FOR EACH ROW EXECUTE FUNCTION provider_settlements_immutable();
--> statement-breakpoint
CREATE TRIGGER provider_settlements_no_truncate
  BEFORE TRUNCATE ON provider_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION provider_settlements_immutable();
