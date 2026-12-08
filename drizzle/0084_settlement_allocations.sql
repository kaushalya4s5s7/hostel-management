ALTER TABLE "payment_allocations" ALTER COLUMN "payment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD COLUMN "settlement_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_settlement_fk" FOREIGN KEY ("settlement_id","org_id") REFERENCES "public"."settlements"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_allocations_settlement_idx" ON "payment_allocations" USING btree ("org_id","settlement_id");--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_one_source" CHECK (("payment_allocations"."payment_id" is null) <> ("payment_allocations"."settlement_id" is null));