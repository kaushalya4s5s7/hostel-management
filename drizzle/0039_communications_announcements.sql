CREATE TABLE "announcement_properties" (
	"org_id" uuid NOT NULL,
	"announcement_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	CONSTRAINT "announcement_properties_announcement_id_property_id_pk" PRIMARY KEY("announcement_id","property_id")
);
--> statement-breakpoint
CREATE TABLE "announcements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"audience_roles" text[] NOT NULL,
	"published_by_user_id" text NOT NULL,
	"published_by_role" text NOT NULL,
	"staff_count" integer NOT NULL,
	"resident_count" integer NOT NULL,
	"recipient_count" integer NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "announcements_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "announcements_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "announcements_title_length" CHECK (length(btrim("announcements"."title")) between 1 and 120),
	CONSTRAINT "announcements_body_length" CHECK (length(btrim("announcements"."body")) between 1 and 5000),
	CONSTRAINT "announcements_roles_valid" CHECK (cardinality("announcements"."audience_roles") > 0 and "announcements"."audience_roles" <@ array['owner', 'admin', 'warden', 'accountant', 'maintenance', 'resident']::text[]),
	CONSTRAINT "announcements_counts_valid" CHECK ("announcements"."staff_count" >= 0 and "announcements"."resident_count" >= 0 and "announcements"."recipient_count" = "announcements"."staff_count" + "announcements"."resident_count")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"link" text,
	"announcement_id" uuid,
	"read_at" timestamp with time zone,
	"dedup_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_org_user_dedup_key" UNIQUE("org_id","user_id","dedup_key"),
	CONSTRAINT "notifications_kind_valid" CHECK ("notifications"."kind" in ('announcement', 'announcement_urgent', 'ticket_update', 'dues_reminder')),
	CONSTRAINT "notifications_link_in_app" CHECK ("notifications"."link" is null or "notifications"."link" like '/%'),
	CONSTRAINT "notifications_title_length" CHECK (length(btrim("notifications"."title")) between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "announcement_properties" ADD CONSTRAINT "announcement_properties_announcement_fk" FOREIGN KEY ("announcement_id","org_id") REFERENCES "public"."announcements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement_properties" ADD CONSTRAINT "announcement_properties_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_published_by_user_id_user_id_fk" FOREIGN KEY ("published_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_announcement_fk" FOREIGN KEY ("announcement_id","org_id") REFERENCES "public"."announcements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcements_org_created_idx" ON "announcements" USING btree ("org_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notifications_inbox_idx" ON "notifications" USING btree ("org_id","user_id","read_at","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notifications_announcement_idx" ON "notifications" USING btree ("org_id","announcement_id") WHERE "notifications"."announcement_id" is not null;