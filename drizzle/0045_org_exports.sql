CREATE TABLE "org_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"failure_reason" text,
	"storage_key" text,
	"size_bytes" bigint,
	"sha256" text,
	"row_counts" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	CONSTRAINT "org_exports_status_valid" CHECK ("org_exports"."status" in ('running', 'ready', 'failed', 'purged')),
	CONSTRAINT "org_exports_ready_has_object" CHECK ("org_exports"."status" <> 'ready' or ("org_exports"."storage_key" is not null and "org_exports"."size_bytes" is not null and "org_exports"."sha256" is not null and "org_exports"."ready_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "org_exports" ADD CONSTRAINT "org_exports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_exports" ADD CONSTRAINT "org_exports_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "org_exports_one_running" ON "org_exports" USING btree ("org_id") WHERE "org_exports"."status" = 'running';--> statement-breakpoint
CREATE INDEX "org_exports_org_started_idx" ON "org_exports" USING btree ("org_id","started_at" DESC NULLS LAST,"id");