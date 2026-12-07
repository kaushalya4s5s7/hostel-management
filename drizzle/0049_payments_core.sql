CREATE TABLE "payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" text,
	"release_reason" text,
	CONSTRAINT "payment_allocations_amount_positive" CHECK ("payment_allocations"."amount_paise" > 0),
	CONSTRAINT "payment_allocations_release_complete" CHECK (("payment_allocations"."released_at" is null) = ("payment_allocations"."release_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"method" text NOT NULL,
	"provider" text,
	"provider_order_id" text,
	"provider_payment_id" text,
	"checkout_url" text,
	"status" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"received_on" date,
	"requested_invoice_ids" uuid[],
	"expires_at" timestamp with time zone,
	"failure_code" text,
	"reference" text,
	"note" text,
	"proof_document_id" uuid,
	"proof_status" text,
	"review_note" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"receipt_number" text,
	"snapshot" jsonb,
	"ledger_transaction_id" uuid,
	"reversed_at" timestamp with time zone,
	"reversed_by" text,
	"reverse_reason" text,
	"pdf_stored_at" timestamp with time zone,
	"reversed_pdf_stored_at" timestamp with time zone,
	"recorded_by" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "payments_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "payments_org_receipt_number_key" UNIQUE("org_id","receipt_number"),
	CONSTRAINT "payments_method_valid" CHECK ("payments"."method" in ('cash', 'bank_transfer', 'upi_offline', 'online')),
	CONSTRAINT "payments_status_valid" CHECK ("payments"."status" in ('pending', 'succeeded', 'failed', 'reversed')),
	CONSTRAINT "payments_proof_status_valid" CHECK ("payments"."proof_status" in ('pending', 'accepted', 'rejected')),
	CONSTRAINT "payments_amount_valid" CHECK ("payments"."amount_paise" > 0 and "payments"."amount_paise" <= 1000000000000),
	CONSTRAINT "payments_reference_required" CHECK ("payments"."method" not in ('bank_transfer', 'upi_offline') or "payments"."reference" is not null),
	CONSTRAINT "payments_receipt_iff_succeeded" CHECK (("payments"."receipt_number" is not null) = ("payments"."status" in ('succeeded', 'reversed')))
);
--> statement-breakpoint
CREATE TABLE "receipt_sequences" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "receipt_sequences_next_positive" CHECK ("receipt_sequences"."next_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_kind_valid";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_valid";--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_released_by_user_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_fk" FOREIGN KEY ("payment_id","org_id") REFERENCES "public"."payments"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_proof_document_id_documents_id_fk" FOREIGN KEY ("proof_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed_by_user_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_ledger_transaction_fk" FOREIGN KEY ("ledger_transaction_id","org_id") REFERENCES "public"."ledger_transactions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_sequences" ADD CONSTRAINT "receipt_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_allocations_invoice_idx" ON "payment_allocations" USING btree ("org_id","invoice_id");--> statement-breakpoint
CREATE INDEX "payment_allocations_payment_idx" ON "payment_allocations" USING btree ("org_id","payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_payment_key" ON "payments" USING btree ("provider","provider_payment_id") WHERE "payments"."provider_payment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_pending_online" ON "payments" USING btree ("org_id","resident_id") WHERE "payments"."method" = 'online' and "payments"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "payments_resident_received_idx" ON "payments" USING btree ("org_id","resident_id","received_on" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "payments_property_received_idx" ON "payments" USING btree ("org_id","property_id","received_on" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "payments_online_status_idx" ON "payments" USING btree ("org_id","status","created_at") WHERE "payments"."method" = 'online';--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_kind_valid" CHECK ("notification_preferences"."kind" in ('announcement', 'announcement_urgent', 'ticket_update', 'dues_reminder', 'payment'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_valid" CHECK ("notifications"."kind" in ('announcement', 'announcement_urgent', 'ticket_update', 'dues_reminder', 'payment'));