-- Review of foundation-07 (N7, ADR-005). Runs as `migrator`.
--
-- app_rw may insert audit rows but not choose `id` or `created_at`: the database assigns
-- both. An explicit id would let a caller backdate history, probe other organisations' ids
-- through unique-key errors, or pre-empt ids so another organisation's next insert collides.
REVOKE INSERT ON audit_log FROM app_rw;
--> statement-breakpoint
GRANT INSERT (org_id, actor_user_id, actor_role, action, entity_type, entity_id, property_id,
              reason, before, after, request_id)
  ON audit_log TO app_rw;
--> statement-breakpoint
-- Correction to 0003's comment: the trigger stops UPDATE/DELETE/TRUNCATE for every role
-- through DML; the owner can still drop or disable it with DDL (migrations are reviewed).
-- Correction to 0004's comment: revoking SELECT stops reading and resetting sequences, but a
-- shared sequence's counter stays observable through pg_sequence_last_value and RETURNING;
-- it reveals total platform volume, not any organisation's rows (accepted, ADR-005).
SELECT 1;
