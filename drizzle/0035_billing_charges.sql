CREATE TABLE "charge_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"monthly_paise" bigint NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charge_templates_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "charge_templates_kind_valid" CHECK ("charge_templates"."kind" in ('fee', 'extra', 'discount', 'concession')),
	CONSTRAINT "charge_templates_amount_valid" CHECK ("charge_templates"."monthly_paise" > 0),
	CONSTRAINT "charge_templates_name_length" CHECK (length(btrim("charge_templates"."name")) between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "stay_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"stay_id" uuid NOT NULL,
	"template_id" uuid,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"monthly_paise" bigint NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"ended_by" text,
	"idempotency_key" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stay_charges_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "stay_charges_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "stay_charges_kind_valid" CHECK ("stay_charges"."kind" in ('fee', 'extra', 'discount', 'concession')),
	CONSTRAINT "stay_charges_amount_valid" CHECK ("stay_charges"."monthly_paise" > 0),
	CONSTRAINT "stay_charges_dates_valid" CHECK ("stay_charges"."effective_to" is null or "stay_charges"."effective_to" > "stay_charges"."effective_from"),
	CONSTRAINT "stay_charges_description_length" CHECK (length(btrim("stay_charges"."description")) between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "charge_templates" ADD CONSTRAINT "charge_templates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charge_templates" ADD CONSTRAINT "charge_templates_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charge_templates" ADD CONSTRAINT "charge_templates_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_charges" ADD CONSTRAINT "stay_charges_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_charges" ADD CONSTRAINT "stay_charges_ended_by_user_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_charges" ADD CONSTRAINT "stay_charges_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_charges" ADD CONSTRAINT "stay_charges_stay_fk" FOREIGN KEY ("stay_id","org_id") REFERENCES "public"."stays"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_charges" ADD CONSTRAINT "stay_charges_template_fk" FOREIGN KEY ("template_id","org_id") REFERENCES "public"."charge_templates"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "charge_templates_active_name_key" ON "charge_templates" USING btree ("property_id",lower("name")) WHERE "charge_templates"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "charge_templates_property_idx" ON "charge_templates" USING btree ("org_id","property_id");--> statement-breakpoint
CREATE INDEX "stay_charges_stay_idx" ON "stay_charges" USING btree ("org_id","stay_id");