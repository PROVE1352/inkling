CREATE TABLE "row_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"page_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"call_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"cells" jsonb,
	"actor_id" uuid,
	"via" text,
	"conn" text,
	"agent" text,
	"source" text NOT NULL,
	"undo_of" uuid,
	"owner_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "row_changes" ADD CONSTRAINT "row_changes_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "row_changes_page_idx" ON "row_changes" USING btree ("page_id","id");--> statement-breakpoint
CREATE INDEX "row_changes_collection_idx" ON "row_changes" USING btree ("collection_id","id");--> statement-breakpoint
CREATE INDEX "row_changes_call_idx" ON "row_changes" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "row_changes_undo_idx" ON "row_changes" USING btree ("undo_of") WHERE "row_changes"."undo_of" IS NOT NULL;