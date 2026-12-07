-- Allocation (feature 4, ADR-007, doc 04 §4.2.4): what Drizzle can't express.
-- btree_gist is a trusted extension in Postgres 16: `migrator` (CREATE on the database) may
-- create it without superuser rights.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
-- A stay's bed belongs to the stay's property (composite foreign key; beds carry the unique key).
ALTER TABLE beds ADD CONSTRAINT beds_id_property_key UNIQUE (id, property_id);
--> statement-breakpoint
ALTER TABLE stays ADD CONSTRAINT stays_bed_fk
  FOREIGN KEY (bed_id, property_id) REFERENCES beds (id, property_id);
--> statement-breakpoint
-- No double allocation (invariant 1, F3.4): one active hold or stay per bed for overlapping dates.
ALTER TABLE stays ADD CONSTRAINT stays_bed_no_overlap
  EXCLUDE USING gist (bed_id WITH =, period WITH &&) WHERE (status = 'active');
--> statement-breakpoint
-- One active stay per resident at a time (a hold is not a stay: a resident may hold the target
-- of a transfer while they live in a bed).
ALTER TABLE stays ADD CONSTRAINT stays_resident_no_overlap
  EXCLUDE USING gist (resident_id WITH =, period WITH &&) WHERE (status = 'active' AND kind = 'stay');
--> statement-breakpoint
-- A period starts before it ends and has a lower bound; a checked-in stay has its billing start.
ALTER TABLE stays ADD CONSTRAINT stays_period_valid
  CHECK (NOT isempty(period) AND lower(period) IS NOT NULL);
--> statement-breakpoint
ALTER TABLE stays ADD CONSTRAINT stays_checked_in_has_billing_start
  CHECK (checked_in_at IS NULL OR (kind = 'stay' AND billing_start IS NOT NULL));
--> statement-breakpoint
-- Tenant isolation, layer 2 (ADR-005): RLS enabled AND forced, one `tenant_isolation` policy.
ALTER TABLE stays ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE stays FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON stays
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
