ALTER TABLE "workspace_webhooks" ADD COLUMN "target_page_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_subtree" text DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_block_id" text;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_heading" text;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD CONSTRAINT "workspace_webhooks_target_page_id_pages_id_fk" FOREIGN KEY ("target_page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_webhooks_target_idx" ON "workspace_webhooks" USING btree ("target_page_id") WHERE "workspace_webhooks"."target_page_id" IS NOT NULL;