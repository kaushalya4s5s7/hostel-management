CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"status" text DEFAULT 'pending_upload' NOT NULL,
	"uploaded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_at" timestamp with time zone,
	CONSTRAINT "documents_storage_key_key" UNIQUE("storage_key"),
	CONSTRAINT "documents_owner_type_valid" CHECK ("documents"."owner_type" in ('resident')),
	CONSTRAINT "documents_kind_valid" CHECK ("documents"."kind" in ('id_proof', 'agreement', 'photo', 'receipt', 'payment_proof', 'evidence')),
	CONSTRAINT "documents_status_valid" CHECK ("documents"."status" in ('pending_upload', 'uploaded', 'verified', 'rejected')),
	CONSTRAINT "documents_content_type_valid" CHECK ("documents"."content_type" in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "documents_size_valid" CHECK ("documents"."size_bytes" between 1 and 5242880),
	CONSTRAINT "documents_storage_key_shape" CHECK ("documents"."storage_key" ~ '^org/[0-9a-f-]{36}/[0-9a-f-]{36}$')
);
--> statement-breakpoint
CREATE TABLE "residents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text,
	"full_name" text NOT NULL,
	"name_normalized" text NOT NULL,
	"email" text,
	"phone_e164" text NOT NULL,
	"emergency_name" text,
	"emergency_phone_e164" text,
	"emergency_relation" text,
	"id_doc_type" text DEFAULT 'none' NOT NULL,
	"id_doc_last4" text,
	"preferred_property_id" uuid,
	"notes" text,
	"status" text DEFAULT 'prospect' NOT NULL,
	"onboarding_status" text DEFAULT 'not_invited' NOT NULL,
	"onboarding_step" integer DEFAULT 0 NOT NULL,
	"rules_ack_at" timestamp with time zone,
	"verification_status" text DEFAULT 'pending' NOT NULL,
	"verification_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "residents_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "residents_name_not_blank" CHECK (length(btrim("residents"."full_name")) > 0),
	CONSTRAINT "residents_phone_e164" CHECK ("residents"."phone_e164" ~ '^[+][1-9][0-9]{7,14}$'),
	CONSTRAINT "residents_emergency_phone_e164" CHECK ("residents"."emergency_phone_e164" is null or "residents"."emergency_phone_e164" ~ '^[+][1-9][0-9]{7,14}$'),
	CONSTRAINT "residents_email_normalized" CHECK ("residents"."email" is null or "residents"."email" = lower(btrim("residents"."email"))),
	CONSTRAINT "residents_id_last4_length" CHECK (length("residents"."id_doc_last4") <= 4),
	CONSTRAINT "residents_id_doc_type_valid" CHECK ("residents"."id_doc_type" in ('none', 'passport', 'driving_licence', 'voter_id', 'pan', 'other')),
	CONSTRAINT "residents_status_valid" CHECK ("residents"."status" in ('prospect', 'active', 'notice', 'checked_out')),
	CONSTRAINT "residents_onboarding_status_valid" CHECK ("residents"."onboarding_status" in ('not_invited', 'invited', 'in_progress', 'submitted')),
	CONSTRAINT "residents_onboarding_step_valid" CHECK ("residents"."onboarding_step" between 0 and 3),
	CONSTRAINT "residents_verification_status_valid" CHECK ("residents"."verification_status" in ('pending', 'verified', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "resident_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_preferred_property_fk" FOREIGN KEY ("preferred_property_id","org_id") REFERENCES "public"."properties"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_org_owner_idx" ON "documents" USING btree ("org_id","owner_type","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "residents_org_user_key" ON "residents" USING btree ("org_id","user_id") WHERE "residents"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "residents_org_created_idx" ON "residents" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "residents_org_property_idx" ON "residents" USING btree ("org_id","preferred_property_id");--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_resident_id_residents_id_fk" FOREIGN KEY ("resident_id") REFERENCES "public"."residents"("id") ON DELETE no action ON UPDATE no action;