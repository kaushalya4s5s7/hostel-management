ALTER TABLE "properties" ADD COLUMN "office_phone" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "emergency_phone" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "office_email" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "office_hours" text;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_office_phone_e164" CHECK ("properties"."office_phone" is null or "properties"."office_phone" ~ '^[+][1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_emergency_phone_e164" CHECK ("properties"."emergency_phone" is null or "properties"."emergency_phone" ~ '^[+][1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_office_hours_length" CHECK ("properties"."office_hours" is null or length("properties"."office_hours") <= 120);