ALTER TABLE "invoice_lines" DROP CONSTRAINT "invoice_lines_kind_valid";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_kind_valid";--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_opening_balance_key" ON "invoices" USING btree ("org_id","resident_id") WHERE "invoices"."kind" = 'opening_balance' and "invoices"."status" <> 'void';--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_kind_valid" CHECK ("invoice_lines"."kind" in ('rent', 'proration', 'deposit', 'fee', 'extra', 'discount', 'concession', 'late_fee', 'adjustment', 'opening_balance'));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_kind_valid" CHECK ("invoices"."kind" in ('cycle', 'adhoc', 'deposit', 'adjustment', 'opening_balance'));