CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"paid_on" date NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_role" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ledger_transaction_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "refunds_settlement_unique" UNIQUE("settlement_id"),
	CONSTRAINT "refunds_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "refunds_amount_positive" CHECK ("refunds"."amount_paise" > 0),
	CONSTRAINT "refunds_method_valid" CHECK ("refunds"."method" in ('cash', 'bank_transfer', 'upi'))
);
--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_settlement_fk" FOREIGN KEY ("settlement_id","org_id") REFERENCES "public"."settlements"("id","org_id") ON DELETE no action ON UPDATE no action;