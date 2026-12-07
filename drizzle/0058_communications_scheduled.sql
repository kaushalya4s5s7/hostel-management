CREATE TABLE "scheduled_announcements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_ids" uuid[] NOT NULL,
	"audience_roles" text[] NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"failure_code" text,
	"announcement_id" uuid,
	"created_by_user_id" text NOT NULL,
	"created_by_role" text NOT NULL,
	"cancelled_by_user_id" text,
	"cancelled_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduled_announcements_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "scheduled_announcements_status_valid" CHECK ("scheduled_announcements"."status" in ('scheduled', 'published', 'cancelled', 'failed')),
	CONSTRAINT "scheduled_announcements_properties_valid" CHECK (cardinality("scheduled_announcements"."property_ids") > 0),
	CONSTRAINT "scheduled_announcements_roles_valid" CHECK (cardinality("scheduled_announcements"."audience_roles") > 0 and "scheduled_announcements"."audience_roles" <@ array['owner', 'admin', 'warden', 'accountant', 'maintenance', 'resident']::text[]),
	CONSTRAINT "scheduled_announcements_title_length" CHECK (length(btrim("scheduled_announcements"."title")) between 1 and 120),
	CONSTRAINT "scheduled_announcements_body_length" CHECK (length(btrim("scheduled_announcements"."body")) between 1 and 5000)
);
--> statement-breakpoint
ALTER TABLE "scheduled_announcements" ADD CONSTRAINT "scheduled_announcements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_announcements" ADD CONSTRAINT "scheduled_announcements_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_announcements" ADD CONSTRAINT "scheduled_announcements_cancelled_by_user_id_user_id_fk" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_announcements" ADD CONSTRAINT "scheduled_announcements_announcement_fk" FOREIGN KEY ("announcement_id","org_id") REFERENCES "public"."announcements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scheduled_announcements_status_idx" ON "scheduled_announcements" USING btree ("org_id","status","publish_at");