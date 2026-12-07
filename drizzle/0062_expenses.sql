CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"category" text NOT NULL,
	"vendor" text NOT NULL,
	"description" text,
	"amount_paise" bigint NOT NULL,
	"spent_on" date NOT NULL,
	"mode" text NOT NULL,
	"receipt_document_id" uuid,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "expenses_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "expenses_category_valid" CHECK ("expenses"."category" in ('utilities', 'repairs', 'salaries', 'food', 'supplies', 'rent_and_lease', 'internet_and_phone', 'other')),
	CONSTRAINT "expenses_mode_valid" CHECK ("expenses"."mode" in ('cash', 'bank_transfer', 'upi', 'card', 'other')),
	CONSTRAINT "expenses_amount_valid" CHECK ("expenses"."amount_paise" between 1 and 1000000000000),
	CONSTRAINT "expenses_spent_on_valid" CHECK ("expenses"."spent_on" >= date '2000-01-01'),
	CONSTRAINT "expenses_vendor_length" CHECK (length(btrim("expenses"."vendor")) between 1 and 120),
	CONSTRAINT "expenses_description_length" CHECK ("expenses"."description" is null or length("expenses"."description") <= 500),
	CONSTRAINT "expenses_void_fields" CHECK (("expenses"."voided_at" is null) = ("expenses"."voided_by" is null) and ("expenses"."voided_at" is null) = ("expenses"."void_reason" is null)),
	CONSTRAINT "expenses_void_reason_length" CHECK ("expenses"."void_reason" is null or length(btrim("expenses"."void_reason")) between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_owner_type_valid";--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_id_org_key" UNIQUE("id","org_id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_user_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_receipt_fk" FOREIGN KEY ("receipt_document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_org_property_spent_idx" ON "expenses" USING btree ("org_id","property_id","spent_on" DESC NULLS LAST,"id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_owner_type_valid" CHECK ("documents"."owner_type" in ('resident', 'ticket', 'payment', 'expense'));