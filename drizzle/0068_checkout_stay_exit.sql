ALTER TABLE "stays" ADD COLUMN "exited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stays" ADD COLUMN "exited_by" text;--> statement-breakpoint
ALTER TABLE "stays" ADD COLUMN "keys_returned" boolean;--> statement-breakpoint
ALTER TABLE "stays" ADD COLUMN "exit_idempotency_key" text;--> statement-breakpoint
ALTER TABLE "stays" ADD CONSTRAINT "stays_exited_by_user_id_fk" FOREIGN KEY ("exited_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stays_org_exit_idempotency_key" ON "stays" USING btree ("org_id","exit_idempotency_key") WHERE "stays"."exit_idempotency_key" is not null;