CREATE TABLE "settlement_deductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"evidence_document_id" uuid,
	"position" integer NOT NULL,
	CONSTRAINT "settlement_deductions_amount_positive" CHECK ("settlement_deductions"."amount_paise" > 0),
	CONSTRAINT "settlement_deductions_category_valid" CHECK ("settlement_deductions"."category" in ('damage', 'missing_item', 'cleaning', 'notice_shortfall', 'unpaid_charges_other'))
);
--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"stay_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"inspection_items" jsonb,
	"inspection_notes" text,
	"inspected_by" text,
	"inspected_at" timestamp with time zone,
	"submitted_by" text,
	"submitted_role" text,
	"submitted_at" timestamp with time zone,
	"submission_count" integer DEFAULT 0 NOT NULL,
	"dispute_reason" text,
	"disputed_at" timestamp with time zone,
	"dispute_response" text,
	"return_reason" text,
	"deposit_held_paise" bigint,
	"deductions_paise" bigint,
	"dues_offset_paise" bigint,
	"credit_due_paise" bigint,
	"refundable_paise" bigint,
	"remaining_dues_paise" bigint,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"ledger_transaction_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlements_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "settlements_status_valid" CHECK ("settlements"."status" in ('draft', 'pending_approval', 'disputed', 'returned', 'approved', 'closed', 'refunded', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_owner_type_valid";--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_kind_valid";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_valid";--> statement-breakpoint
ALTER TABLE "settlement_deductions" ADD CONSTRAINT "settlement_deductions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_deductions" ADD CONSTRAINT "settlement_deductions_settlement_fk" FOREIGN KEY ("settlement_id","org_id") REFERENCES "public"."settlements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_deductions" ADD CONSTRAINT "settlement_deductions_evidence_fk" FOREIGN KEY ("evidence_document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_inspected_by_user_id_fk" FOREIGN KEY ("inspected_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_submitted_by_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "settlement_deductions_settlement_idx" ON "settlement_deductions" USING btree ("settlement_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "settlements_one_live_per_stay" ON "settlements" USING btree ("stay_id") WHERE "settlements"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "settlements_org_property_status_idx" ON "settlements" USING btree ("org_id","property_id","status","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "settlements_org_resident_idx" ON "settlements" USING btree ("org_id","resident_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_owner_type_valid" CHECK ("documents"."owner_type" in ('resident', 'ticket', 'payment', 'expense', 'settlement'));--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_kind_valid" CHECK ("notification_preferences"."kind" in ('announcement', 'announcement_urgent', 'ticket_update', 'dues_reminder', 'payment', 'checkout_update'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_valid" CHECK ("notifications"."kind" in ('announcement', 'announcement_urgent', 'ticket_update', 'dues_reminder', 'payment', 'checkout_update'));