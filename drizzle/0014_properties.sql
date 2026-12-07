CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"notice_days" integer DEFAULT 30 NOT NULL,
	"billing_day" integer DEFAULT 1 NOT NULL,
	"grace_days" integer DEFAULT 5 NOT NULL,
	"late_fee_paise" bigint DEFAULT 0 NOT NULL,
	"hold_hours" integer DEFAULT 48 NOT NULL,
	"checkout_retention_days" integer DEFAULT 90 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "properties_org_code_key" UNIQUE("org_id","code"),
	CONSTRAINT "properties_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "properties_code_format" CHECK ("properties"."code" ~ '^[A-Z0-9-]{2,12}$'),
	CONSTRAINT "properties_mode_valid" CHECK ("properties"."mode" in ('pg', 'hostel', 'coliving')),
	CONSTRAINT "properties_status_valid" CHECK ("properties"."status" in ('active', 'archived')),
	CONSTRAINT "properties_notice_days_valid" CHECK ("properties"."notice_days" >= 0),
	CONSTRAINT "properties_billing_day_valid" CHECK ("properties"."billing_day" between 1 and 28),
	CONSTRAINT "properties_grace_days_valid" CHECK ("properties"."grace_days" >= 0),
	CONSTRAINT "properties_late_fee_valid" CHECK ("properties"."late_fee_paise" >= 0),
	CONSTRAINT "properties_hold_hours_valid" CHECK ("properties"."hold_hours" >= 0),
	CONSTRAINT "properties_retention_days_valid" CHECK ("properties"."checkout_retention_days" >= 0),
	CONSTRAINT "properties_archived_at_matches_status" CHECK (("properties"."status" = 'archived') = ("properties"."archived_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_properties" ADD CONSTRAINT "membership_properties_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Tenant isolation, layer 2 (ADR-005): RLS enabled AND forced, one `tenant_isolation` policy.
ALTER TABLE properties ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE properties FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON properties
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
