ALTER TABLE "subscriptions" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "closed_by" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "status_before_closure" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_closed_by_user_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_closure_matches_status" CHECK (("subscriptions"."status" = 'closed') = ("subscriptions"."closed_at" is not null and "subscriptions"."purge_after" is not null and "subscriptions"."status_before_closure" is not null));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_closure_all_or_none" CHECK (("subscriptions"."closed_at" is null) = ("subscriptions"."purge_after" is null) and ("subscriptions"."closed_at" is null) = ("subscriptions"."status_before_closure" is null));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_status_before_closure_valid" CHECK ("subscriptions"."status_before_closure" is null or "subscriptions"."status_before_closure" in ('trialing', 'active', 'read_only'));