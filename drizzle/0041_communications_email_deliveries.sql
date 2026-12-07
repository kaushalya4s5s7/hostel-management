CREATE TABLE "email_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"to_masked" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"provider_message_id" text,
	"error_code" text,
	"dedup_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_deliveries_org_dedup_key" UNIQUE("org_id","dedup_key"),
	CONSTRAINT "email_deliveries_source_valid" CHECK ("email_deliveries"."source_type" in ('announcement', 'invoice')),
	CONSTRAINT "email_deliveries_kind_valid" CHECK ("email_deliveries"."kind" in ('announcement', 'announcement_urgent', 'dues_reminder')),
	CONSTRAINT "email_deliveries_status_valid" CHECK ("email_deliveries"."status" in ('queued', 'sending', 'sent', 'failed', 'skipped', 'bounced')),
	CONSTRAINT "email_deliveries_attempts_valid" CHECK ("email_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_deliveries_source_idx" ON "email_deliveries" USING btree ("org_id","source_type","source_id","status");--> statement-breakpoint
CREATE INDEX "email_deliveries_pending_idx" ON "email_deliveries" USING btree ("status","locked_until") WHERE "email_deliveries"."status" in ('queued', 'sending');