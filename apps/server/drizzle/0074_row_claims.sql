DROP INDEX "section_suggestions_open_key";--> statement-breakpoint
ALTER TABLE "page_changes" ADD COLUMN "agent" text;--> statement-breakpoint
ALTER TABLE "page_changes" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "row_changes" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "section_leases" ADD COLUMN "agent" text;--> statement-breakpoint
ALTER TABLE "section_leases" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "section_suggestions" ADD COLUMN "agent" text;--> statement-breakpoint
ALTER TABLE "section_suggestions" ADD COLUMN "run_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "section_suggestions_open_key" ON "section_suggestions" USING btree ("page_id","anchor","author_id","connection",coalesce(agent, '')) WHERE status = 'open';