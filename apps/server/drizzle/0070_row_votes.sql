CREATE TABLE "row_votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"field_id" text NOT NULL,
	"user_id" uuid,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "row_votes_uq" UNIQUE("page_id","collection_id","field_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "row_votes" ADD CONSTRAINT "row_votes_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "row_votes" ADD CONSTRAINT "row_votes_collection_id_pages_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "row_votes" ADD CONSTRAINT "row_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "row_votes_collection_idx" ON "row_votes" USING btree ("collection_id","field_id","user_id");--> statement-breakpoint
CREATE INDEX "row_votes_user_idx" ON "row_votes" USING btree ("user_id");