CREATE TABLE "ticket_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"type" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"note" text,
	"actor_user_id" text,
	"actor_role" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_events_type_valid" CHECK ("ticket_events"."type" in ('created', 'assigned', 'started', 'resolved', 'closed', 'reopened', 'priority_changed', 'emergency_routed')),
	CONSTRAINT "ticket_events_from_status_valid" CHECK ("ticket_events"."from_status" is null or "ticket_events"."from_status" in ('open', 'assigned', 'in_progress', 'resolved', 'closed', 'reopened')),
	CONSTRAINT "ticket_events_to_status_valid" CHECK ("ticket_events"."to_status" is null or "ticket_events"."to_status" in ('open', 'assigned', 'in_progress', 'resolved', 'closed', 'reopened'))
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_id" uuid,
	"bed_id" uuid,
	"resident_id" uuid,
	"raised_by_user_id" text NOT NULL,
	"raised_by_role" text NOT NULL,
	"category" text NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"location_note" text,
	"assignee_membership_id" uuid,
	"team" text,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "tickets_org_idempotency_key" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "tickets_category_valid" CHECK ("tickets"."category" in ('electrical', 'plumbing', 'furniture', 'appliance', 'internet', 'cleaning', 'pest_control', 'security', 'other')),
	CONSTRAINT "tickets_priority_valid" CHECK ("tickets"."priority" in ('low', 'normal', 'high', 'emergency')),
	CONSTRAINT "tickets_status_valid" CHECK ("tickets"."status" in ('open', 'assigned', 'in_progress', 'resolved', 'closed', 'reopened')),
	CONSTRAINT "tickets_team_valid" CHECK ("tickets"."team" is null or "tickets"."team" in ('maintenance', 'warden')),
	CONSTRAINT "tickets_raised_by_role_valid" CHECK ("tickets"."raised_by_role" in ('owner', 'admin', 'warden', 'accountant', 'maintenance', 'resident')),
	CONSTRAINT "tickets_title_length" CHECK (length(btrim("tickets"."title")) between 1 and 120),
	CONSTRAINT "tickets_description_length" CHECK (length(btrim("tickets"."description")) between 1 and 2000),
	CONSTRAINT "tickets_location_note_length" CHECK ("tickets"."location_note" is null or length("tickets"."location_note") <= 200),
	CONSTRAINT "tickets_bed_has_room" CHECK ("tickets"."bed_id" is null or "tickets"."room_id" is not null),
	CONSTRAINT "tickets_team_with_assignee" CHECK (("tickets"."assignee_membership_id" is null) = ("tickets"."team" is null))
);
--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_ticket_fk" FOREIGN KEY ("ticket_id","org_id") REFERENCES "public"."tickets"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_bed_id_beds_id_fk" FOREIGN KEY ("bed_id") REFERENCES "public"."beds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_raised_by_user_id_user_id_fk" FOREIGN KEY ("raised_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_room_fk" FOREIGN KEY ("room_id","property_id") REFERENCES "public"."rooms"("id","property_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_resident_fk" FOREIGN KEY ("resident_id","org_id") REFERENCES "public"."residents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_assignee_fk" FOREIGN KEY ("assignee_membership_id","org_id") REFERENCES "public"."memberships"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_events_ticket_idx" ON "ticket_events" USING btree ("ticket_id","id");--> statement-breakpoint
CREATE INDEX "tickets_queue_idx" ON "tickets" USING btree ("org_id","property_id","status","priority","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tickets_assignee_idx" ON "tickets" USING btree ("org_id","assignee_membership_id","status");--> statement-breakpoint
CREATE INDEX "tickets_resident_idx" ON "tickets" USING btree ("org_id","resident_id");