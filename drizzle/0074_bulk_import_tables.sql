CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending_upload' NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"storage_key" text,
	"file_sha256" text,
	"headers" jsonb,
	"mapping" jsonb,
	"cutover_date" date,
	"source" text,
	"note" text,
	"row_count" integer DEFAULT 0 NOT NULL,
	"counts" jsonb,
	"cursor_row" integer DEFAULT 0 NOT NULL,
	"control_count" integer,
	"control_total_paise" bigint,
	"last_error" text,
	"job_id" uuid,
	"created_by" text NOT NULL,
	"created_role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"commit_started_at" timestamp with time zone,
	"committed_at" timestamp with time zone,
	CONSTRAINT "import_batches_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "import_batches_kind_valid" CHECK ("import_batches"."kind" in ('inventory', 'residents', 'opening_balances', 'occupancy')),
	CONSTRAINT "import_batches_status_valid" CHECK ("import_batches"."status" in ('pending_upload', 'uploaded', 'parsing', 'parsed', 'mapped', 'validating', 'validated', 'committing', 'committed', 'failed', 'cancelled')),
	CONSTRAINT "import_batches_counts_valid" CHECK ("import_batches"."row_count" >= 0 and "import_batches"."cursor_row" >= 0 and "import_batches"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"data" jsonb NOT NULL,
	"norm" jsonb,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resolution" text,
	"target_id" uuid,
	"committed_at" timestamp with time zone,
	CONSTRAINT "import_rows_batch_row_key" UNIQUE("batch_id","row_number"),
	CONSTRAINT "import_rows_outcome_valid" CHECK ("import_rows"."outcome" in ('pending', 'valid', 'invalid', 'duplicate', 'exists')),
	CONSTRAINT "import_rows_resolution_valid" CHECK ("import_rows"."resolution" is null or "import_rows"."resolution" in ('skip', 'create')),
	CONSTRAINT "import_rows_row_number_valid" CHECK ("import_rows"."row_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_batch_fk" FOREIGN KEY ("batch_id","org_id") REFERENCES "public"."import_batches"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_batches_org_kind_hash_key" ON "import_batches" USING btree ("org_id","kind","file_sha256") WHERE "import_batches"."status" <> 'cancelled' and "import_batches"."file_sha256" is not null;--> statement-breakpoint
CREATE INDEX "import_batches_org_created_idx" ON "import_batches" USING btree ("org_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "import_rows_batch_outcome_idx" ON "import_rows" USING btree ("batch_id","outcome","row_number");