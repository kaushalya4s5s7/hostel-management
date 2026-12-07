CREATE TABLE "stays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"bed_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"period" daterange NOT NULL,
	"hold_expires_at" timestamp with time zone,
	"monthly_rate_paise" bigint,
	"deposit_paise" bigint,
	"billing_cycle" text,
	"billing_start" date,
	"checked_in_at" timestamp with time zone,
	"rules_ack_at" timestamp with time zone,
	"keys_issued" boolean,
	"backdated" boolean DEFAULT false NOT NULL,
	"previous_stay_id" uuid,
	"from_hold_id" uuid,
	"transfer_reason" text,
	"cancel_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" text,
	"idempotency_key" text,
	"check_in_key" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stays_kind_valid" CHECK ("stays"."kind" in ('hold', 'stay')),
	CONSTRAINT "stays_status_valid" CHECK ("stays"."status" in ('active', 'ended', 'cancelled', 'expired')),
	CONSTRAINT "stays_billing_cycle_valid" CHECK ("stays"."billing_cycle" is null or "stays"."billing_cycle" in ('monthly', 'quarterly', 'semester', 'annual')),
	CONSTRAINT "stays_hold_has_expiry" CHECK ("stays"."kind" <> 'hold' or "stays"."hold_expires_at" is not null),
	CONSTRAINT "stays_amounts_valid" CHECK (("stays"."monthly_rate_paise" is null or "stays"."monthly_rate_paise" >= 0) and ("stays"."deposit_paise" is null or "stays"."deposit_paise" >= 0)),
	CONSTRAINT "stays_stay_has_terms" CHECK ("stays"."kind" <> 'stay' or ("stays"."monthly_rate_paise" is not null and "stays"."deposit_paise" is not null and "stays"."billing_cycle" is not null))
);
--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_previous_stay_id_stays_id_fk" FOREIGN KEY ("previous_stay_id") REFERENCES "public"."stays"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_from_hold_id_stays_id_fk" FOREIGN KEY ("from_hold_id") REFERENCES "public"."stays"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stays_org_idempotency_key" ON "stays" USING btree ("org_id","idempotency_key") WHERE "stays"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "stays_org_check_in_key" ON "stays" USING btree ("org_id","check_in_key") WHERE "stays"."check_in_key" is not null;--> statement-breakpoint
CREATE INDEX "stays_org_bed_idx" ON "stays" USING btree ("org_id","bed_id");--> statement-breakpoint
CREATE INDEX "stays_org_property_status_kind_idx" ON "stays" USING btree ("org_id","property_id","status","kind");--> statement-breakpoint
CREATE INDEX "stays_org_resident_idx" ON "stays" USING btree ("org_id","resident_id");