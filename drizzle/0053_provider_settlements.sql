CREATE TABLE "provider_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"settlement_ref" text NOT NULL,
	"provider_payment_id" text NOT NULL,
	"gross_paise" bigint NOT NULL,
	"fee_paise" bigint NOT NULL,
	"tax_paise" bigint NOT NULL,
	"net_paise" bigint NOT NULL,
	"settled_on" date NOT NULL,
	"notes_org" boolean DEFAULT false NOT NULL,
	"matched_payment_id" uuid,
	"matched_by" text,
	"matched_at" timestamp with time zone,
	"fee_transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_settlements_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "provider_settlements_natural_key" UNIQUE("org_id","provider","settlement_ref","provider_payment_id"),
	CONSTRAINT "provider_settlements_amounts_valid" CHECK ("provider_settlements"."gross_paise" > 0 and "provider_settlements"."fee_paise" >= 0 and "provider_settlements"."tax_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_owner_type_valid";--> statement-breakpoint
ALTER TABLE "ledger_transactions" DROP CONSTRAINT "ledger_transactions_type_valid";--> statement-breakpoint
ALTER TABLE "provider_settlements" ADD CONSTRAINT "provider_settlements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_settlements" ADD CONSTRAINT "provider_settlements_matched_by_user_id_fk" FOREIGN KEY ("matched_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_settlements" ADD CONSTRAINT "provider_settlements_payment_fk" FOREIGN KEY ("matched_payment_id","org_id") REFERENCES "public"."payments"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_settlements" ADD CONSTRAINT "provider_settlements_fee_transaction_fk" FOREIGN KEY ("fee_transaction_id","org_id") REFERENCES "public"."ledger_transactions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_settlements_one_per_payment" ON "provider_settlements" USING btree ("matched_payment_id") WHERE "provider_settlements"."matched_payment_id" is not null;--> statement-breakpoint
CREATE INDEX "provider_settlements_org_settled_idx" ON "provider_settlements" USING btree ("org_id","settled_on" DESC NULLS LAST,"id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_owner_type_valid" CHECK ("documents"."owner_type" in ('resident', 'ticket', 'payment'));--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_type_valid" CHECK ("ledger_transactions"."type" in ('charge', 'payment', 'allocation_credit', 'adjustment', 'deposit', 'settlement', 'refund', 'opening_balance', 'reversal', 'provider_fee'));