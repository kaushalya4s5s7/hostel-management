CREATE TABLE "payment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"kind" text NOT NULL,
	"payment_id" uuid NOT NULL,
	"provider_payment_id" text,
	"amount_paise" bigint,
	"body_sha256" text NOT NULL,
	"outcome" text NOT NULL,
	"error_code" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_events_org_provider_event_key" UNIQUE("org_id","provider","event_id"),
	CONSTRAINT "payment_events_outcome_valid" CHECK ("payment_events"."outcome" in ('applied', 'no_change', 'duplicate', 'error')),
	CONSTRAINT "payment_events_error_has_code" CHECK (("payment_events"."outcome" = 'error') = ("payment_events"."error_code" is not null))
);
--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_fk" FOREIGN KEY ("payment_id","org_id") REFERENCES "public"."payments"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_events_payment_idx" ON "payment_events" USING btree ("org_id","payment_id");