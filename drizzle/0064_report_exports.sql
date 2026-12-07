CREATE TABLE "report_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"report" text NOT NULL,
	"format" text NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"row_count" integer,
	"size_bytes" bigint,
	"storage_key" text,
	"job_id" uuid,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	CONSTRAINT "report_exports_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "report_exports_report_valid" CHECK ("report_exports"."report" in ('occupancy', 'vacancy', 'arrivals', 'overdue', 'tickets', 'expenses')),
	CONSTRAINT "report_exports_format_valid" CHECK ("report_exports"."format" in ('csv', 'xlsx', 'pdf')),
	CONSTRAINT "report_exports_status_valid" CHECK ("report_exports"."status" in ('queued', 'running', 'ready', 'failed')),
	CONSTRAINT "report_exports_ready_has_object" CHECK ("report_exports"."status" <> 'ready' or ("report_exports"."storage_key" is not null and "report_exports"."size_bytes" is not null and "report_exports"."row_count" is not null and "report_exports"."ready_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_exports_org_requester_idx" ON "report_exports" USING btree ("org_id","requested_by","created_at" DESC NULLS LAST,"id");