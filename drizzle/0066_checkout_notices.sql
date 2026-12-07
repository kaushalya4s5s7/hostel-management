CREATE TABLE "notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"stay_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"submitted_by" text NOT NULL,
	"submitted_role" text NOT NULL,
	"intended_exit_date" date,
	"computed_exit_date" date NOT NULL,
	"reason" text,
	"original" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" text,
	"withdrawal_reason" text,
	"completed_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notices_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "notices_status_valid" CHECK ("notices"."status" in ('active', 'withdrawn', 'completed')),
	CONSTRAINT "notices_role_valid" CHECK ("notices"."submitted_role" in ('owner', 'admin', 'warden', 'accountant', 'maintenance', 'resident')),
	CONSTRAINT "notices_withdrawal_complete" CHECK ("notices"."status" <> 'withdrawn' or ("notices"."withdrawn_at" is not null and "notices"."withdrawn_by" is not null and "notices"."withdrawal_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_submitted_by_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_withdrawn_by_user_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notices_one_active_per_stay" ON "notices" USING btree ("stay_id") WHERE "notices"."status" = 'active';--> statement-breakpoint
CREATE INDEX "notices_org_property_status_exit_idx" ON "notices" USING btree ("org_id","property_id","status","computed_exit_date");--> statement-breakpoint
CREATE INDEX "notices_org_resident_idx" ON "notices" USING btree ("org_id","resident_id");