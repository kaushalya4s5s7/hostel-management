CREATE INDEX "residents_org_phone_idx" ON "residents" USING btree ("org_id","phone_e164");--> statement-breakpoint
CREATE INDEX "residents_org_email_idx" ON "residents" USING btree ("org_id","email");--> statement-breakpoint
CREATE INDEX "residents_org_name_last4_idx" ON "residents" USING btree ("org_id","name_normalized","id_doc_last4");