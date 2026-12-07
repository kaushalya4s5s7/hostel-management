CREATE TABLE "beds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"code" text NOT NULL,
	"condition" text DEFAULT 'ready' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beds_property_code_key" UNIQUE("property_id","code"),
	CONSTRAINT "beds_code_not_blank" CHECK (length(btrim("beds"."code")) > 0),
	CONSTRAINT "beds_condition_valid" CHECK ("beds"."condition" in ('ready', 'cleaning', 'maintenance', 'blocked'))
);
--> statement-breakpoint
CREATE TABLE "rate_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"room_type_id" uuid NOT NULL,
	"monthly_paise" bigint NOT NULL,
	"deposit_paise" bigint NOT NULL,
	"effective_from" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rate_cards_type_date_key" UNIQUE("room_type_id","effective_from"),
	CONSTRAINT "rate_cards_monthly_valid" CHECK ("rate_cards"."monthly_paise" >= 0),
	CONSTRAINT "rate_cards_deposit_valid" CHECK ("rate_cards"."deposit_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "room_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"name" text NOT NULL,
	"capacity" integer NOT NULL,
	"amenities" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_types_property_name_key" UNIQUE("property_id","name"),
	CONSTRAINT "room_types_id_property_key" UNIQUE("id","property_id"),
	CONSTRAINT "room_types_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "room_types_name_not_blank" CHECK (length(btrim("room_types"."name")) > 0),
	CONSTRAINT "room_types_capacity_valid" CHECK ("room_types"."capacity" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"block_id" uuid,
	"floor_id" uuid,
	"room_type_id" uuid NOT NULL,
	"number" text NOT NULL,
	"accessible" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rooms_property_number_key" UNIQUE("property_id","number"),
	CONSTRAINT "rooms_id_property_key" UNIQUE("id","property_id"),
	CONSTRAINT "rooms_number_not_blank" CHECK (length(btrim("rooms"."number")) > 0)
);
--> statement-breakpoint
ALTER TABLE "beds" ADD CONSTRAINT "beds_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beds" ADD CONSTRAINT "beds_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beds" ADD CONSTRAINT "beds_room_fk" FOREIGN KEY ("room_id","property_id") REFERENCES "public"."rooms"("id","property_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_room_type_fk" FOREIGN KEY ("room_type_id","org_id") REFERENCES "public"."room_types"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_types" ADD CONSTRAINT "room_types_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_types" ADD CONSTRAINT "room_types_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_property_fk" FOREIGN KEY ("property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_block_fk" FOREIGN KEY ("block_id","property_id") REFERENCES "public"."blocks"("id","property_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_floor_fk" FOREIGN KEY ("floor_id","property_id") REFERENCES "public"."floors"("id","property_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_room_type_fk" FOREIGN KEY ("room_type_id","property_id") REFERENCES "public"."room_types"("id","property_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "beds_org_property_condition_idx" ON "beds" USING btree ("org_id","property_id","condition");--> statement-breakpoint
CREATE INDEX "beds_room_idx" ON "beds" USING btree ("room_id");
--> statement-breakpoint
-- Tenant isolation, layer 2 (ADR-005): RLS enabled AND forced, one `tenant_isolation` policy.
ALTER TABLE room_types ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE room_types FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON room_types
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE rate_cards ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE rate_cards FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON rate_cards
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE rooms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE rooms FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON rooms
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE beds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE beds FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON beds
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
