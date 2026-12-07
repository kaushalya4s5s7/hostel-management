ALTER TABLE "documents" DROP CONSTRAINT "documents_status_valid";--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_status_valid" CHECK ("documents"."status" in ('pending_upload', 'uploaded', 'verified', 'rejected', 'purged'));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_purged_only_when_closed" CHECK ("subscriptions"."purged_at" is null or "subscriptions"."status" = 'closed');