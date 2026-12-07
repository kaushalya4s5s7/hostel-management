CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"max_beds" integer NOT NULL,
	"max_properties" integer NOT NULL,
	"indicative_price_paise" integer NOT NULL,
	"sort_order" integer NOT NULL,
	CONSTRAINT "plans_code_unique" UNIQUE("code"),
	CONSTRAINT "plans_limits_valid" CHECK ("plans"."max_beds" > 0 and "plans"."max_properties" > 0),
	CONSTRAINT "plans_price_valid" CHECK ("plans"."indicative_price_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"status" text NOT NULL,
	"trial_ends_at" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_org_key" UNIQUE("org_id"),
	CONSTRAINT "subscriptions_status_valid" CHECK ("subscriptions"."status" in ('trialing', 'active', 'read_only', 'closed')),
	CONSTRAINT "subscriptions_trial_has_end" CHECK ("subscriptions"."status" <> 'trialing' or "subscriptions"."trial_ends_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;