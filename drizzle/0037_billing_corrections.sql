CREATE TABLE "invoice_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"line_kind" text,
	"amount_paise" bigint NOT NULL,
	"reason" text NOT NULL,
	"status" text NOT NULL,
	"requested_by" text NOT NULL,
	"requested_role" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"result_invoice_id" uuid,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_corrections_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "invoice_corrections_kind_valid" CHECK ("invoice_corrections"."kind" in ('adjustment', 'void')),
	CONSTRAINT "invoice_corrections_status_valid" CHECK ("invoice_corrections"."status" in ('pending_approval', 'applied', 'rejected')),
	CONSTRAINT "invoice_corrections_line_kind_valid" CHECK ("invoice_corrections"."line_kind" is null or "invoice_corrections"."line_kind" in ('rent', 'fee', 'extra')),
	CONSTRAINT "invoice_corrections_shape" CHECK (("invoice_corrections"."kind" = 'adjustment') = ("invoice_corrections"."line_kind" is not null)),
	CONSTRAINT "invoice_corrections_decided" CHECK (("invoice_corrections"."status" <> 'pending_approval' or ("invoice_corrections"."decided_by" is null and "invoice_corrections"."decided_at" is null)) and ("invoice_corrections"."status" <> 'rejected' or "invoice_corrections"."decided_by" is not null)),
	CONSTRAINT "invoice_corrections_reason_length" CHECK (length(btrim("invoice_corrections"."reason")) between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "invoice_corrections" ADD CONSTRAINT "invoice_corrections_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_corrections" ADD CONSTRAINT "invoice_corrections_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_corrections" ADD CONSTRAINT "invoice_corrections_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_corrections" ADD CONSTRAINT "invoice_corrections_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_corrections" ADD CONSTRAINT "invoice_corrections_result_fk" FOREIGN KEY ("result_invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_corrections_pending_idx" ON "invoice_corrections" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "invoice_corrections_invoice_idx" ON "invoice_corrections" USING btree ("invoice_id");