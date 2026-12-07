CREATE TABLE "billing_settings" (
	"property_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_start_month" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_settings_month_valid" CHECK ("billing_settings"."cycle_start_month" between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE "cycle_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"pass" integer DEFAULT 1 NOT NULL,
	"cursor_resident_id" uuid,
	"residents_examined" integer DEFAULT 0 NOT NULL,
	"invoices_issued" integer DEFAULT 0 NOT NULL,
	"credits_issued" integer DEFAULT 0 NOT NULL,
	"total_paise" bigint DEFAULT 0 NOT NULL,
	"last_error" text,
	"started_by" text NOT NULL,
	"started_role" text NOT NULL,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "cycle_runs_property_period_key" UNIQUE("property_id","period_start"),
	CONSTRAINT "cycle_runs_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "cycle_runs_status_valid" CHECK ("cycle_runs"."status" in ('queued', 'running', 'completed', 'failed')),
	CONSTRAINT "cycle_runs_counts_valid" CHECK ("cycle_runs"."pass" >= 1 and "cycle_runs"."residents_examined" >= 0 and "cycle_runs"."invoices_issued" >= 0 and "cycle_runs"."credits_issued" >= 0)
);
--> statement-breakpoint
CREATE TABLE "invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"stay_id" uuid,
	"stay_charge_id" uuid,
	"period_from" date,
	"period_to" date,
	"capped" boolean DEFAULT false NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "invoice_lines_invoice_position_key" UNIQUE("invoice_id","position"),
	CONSTRAINT "invoice_lines_kind_valid" CHECK ("invoice_lines"."kind" in ('rent', 'proration', 'deposit', 'fee', 'extra', 'discount', 'concession', 'late_fee', 'adjustment')),
	CONSTRAINT "invoice_lines_period_valid" CHECK (("invoice_lines"."period_from" is null) = ("invoice_lines"."period_to" is null) and ("invoice_lines"."period_from" is null or "invoice_lines"."period_to" > "invoice_lines"."period_from")),
	CONSTRAINT "invoice_lines_description_length" CHECK (length(btrim("invoice_lines"."description")) between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "invoice_sequences" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"next_number" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "invoice_sequences_next_valid" CHECK ("invoice_sequences"."next_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"stay_id" uuid,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"period_start" date,
	"issue_date" date NOT NULL,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"total_paise" bigint NOT NULL,
	"snapshot" jsonb NOT NULL,
	"late_fee_paise" bigint DEFAULT 0 NOT NULL,
	"late_fee_from" date,
	"adjusts_invoice_id" uuid,
	"adjustment_reason" text,
	"cycle_run_id" uuid,
	"created_by" text,
	"created_role" text,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text,
	"pdf_stored_at" timestamp with time zone,
	"void_pdf_stored_at" timestamp with time zone,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "invoices_org_number_key" UNIQUE("org_id","number"),
	CONSTRAINT "invoices_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "invoices_kind_valid" CHECK ("invoices"."kind" in ('cycle', 'adhoc', 'deposit', 'adjustment')),
	CONSTRAINT "invoices_status_valid" CHECK ("invoices"."status" in ('issued', 'partially_paid', 'paid', 'void')),
	CONSTRAINT "invoices_adjustment_reason_valid" CHECK ("invoices"."adjustment_reason" is null or "invoices"."adjustment_reason" in ('manual', 'stay_credit', 'late_fee')),
	CONSTRAINT "invoices_total_valid" CHECK ("invoices"."kind" = 'adjustment' or "invoices"."total_paise" >= 0),
	CONSTRAINT "invoices_adjustment_link" CHECK (("invoices"."kind" = 'adjustment') = ("invoices"."adjusts_invoice_id" is not null) and ("invoices"."kind" = 'adjustment') = ("invoices"."adjustment_reason" is not null)),
	CONSTRAINT "invoices_cycle_has_period" CHECK ("invoices"."kind" <> 'cycle' or "invoices"."period_start" is not null),
	CONSTRAINT "invoices_late_fee_valid" CHECK ("invoices"."late_fee_paise" >= 0),
	CONSTRAINT "invoices_void_fields" CHECK (("invoices"."status" = 'void') = ("invoices"."voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"resident_id" uuid,
	"account" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "ledger_entries_account_valid" CHECK ("ledger_entries"."account" in ('receivable', 'deposit_liability', 'revenue_rent', 'revenue_fees', 'revenue_deductions', 'cash_clearing', 'provider_fees')),
	CONSTRAINT "ledger_entries_amount_nonzero" CHECK ("ledger_entries"."amount_paise" <> 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"resident_id" uuid,
	"type" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"reverses_transaction_id" uuid,
	"memo" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_transactions_reverses_transaction_id_unique" UNIQUE("reverses_transaction_id"),
	CONSTRAINT "ledger_transactions_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "ledger_transactions_type_valid" CHECK ("ledger_transactions"."type" in ('charge', 'payment', 'allocation_credit', 'adjustment', 'deposit', 'settlement', 'refund', 'opening_balance', 'reversal'))
);
--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_runs" ADD CONSTRAINT "cycle_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_runs" ADD CONSTRAINT "cycle_runs_started_by_user_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_runs" ADD CONSTRAINT "cycle_runs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_runs" ADD CONSTRAINT "cycle_runs_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_fk" FOREIGN KEY ("invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_sequences" ADD CONSTRAINT "invoice_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_voided_by_user_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_adjusts_fk" FOREIGN KEY ("adjusts_invoice_id","org_id") REFERENCES "public"."invoices"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_cycle_run_fk" FOREIGN KEY ("cycle_run_id","org_id") REFERENCES "public"."cycle_runs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_transaction_fk" FOREIGN KEY ("transaction_id","org_id") REFERENCES "public"."ledger_transactions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_reverses_fk" FOREIGN KEY ("reverses_transaction_id","org_id") REFERENCES "public"."ledger_transactions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cycle_runs_org_property_idx" ON "cycle_runs" USING btree ("org_id","property_id","period_start");--> statement-breakpoint
CREATE INDEX "invoice_lines_stay_idx" ON "invoice_lines" USING btree ("stay_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_cycle_key" ON "invoices" USING btree ("org_id","property_id","resident_id","period_start") WHERE "invoices"."kind" = 'cycle' and "invoices"."status" <> 'void';--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_deposit_stay_key" ON "invoices" USING btree ("stay_id") WHERE "invoices"."kind" = 'deposit' and "invoices"."status" <> 'void';--> statement-breakpoint
CREATE INDEX "invoices_property_issue_idx" ON "invoices" USING btree ("org_id","property_id","issue_date" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "invoices_resident_issue_idx" ON "invoices" USING btree ("org_id","resident_id","issue_date" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "invoices_adjusts_idx" ON "invoices" USING btree ("adjusts_invoice_id");--> statement-breakpoint
CREATE INDEX "ledger_entries_transaction_idx" ON "ledger_entries" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "ledger_entries_resident_account_idx" ON "ledger_entries" USING btree ("org_id","resident_id","account");--> statement-breakpoint
CREATE INDEX "ledger_transactions_source_idx" ON "ledger_transactions" USING btree ("org_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "ledger_transactions_resident_idx" ON "ledger_transactions" USING btree ("org_id","resident_id");