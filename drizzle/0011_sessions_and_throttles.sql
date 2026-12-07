CREATE TABLE "auth_throttles" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"window_start" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "absolute_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "auth_throttles_window_start_idx" ON "auth_throttles" USING btree ("window_start");