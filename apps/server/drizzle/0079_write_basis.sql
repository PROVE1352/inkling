CREATE TABLE "write_basis" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"page_id" uuid NOT NULL,
	"section" text DEFAULT '' NOT NULL,
	"section_version" text,
	"source_id" uuid NOT NULL,
	"source_section" text DEFAULT '' NOT NULL,
	"source_anchor" text,
	"said" text NOT NULL,
	"call_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "write_basis" ADD CONSTRAINT "write_basis_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_basis" ADD CONSTRAINT "write_basis_source_id_pages_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "write_basis_key" ON "write_basis" USING btree ("page_id","section","source_id","source_section","call_id");--> statement-breakpoint
CREATE INDEX "write_basis_source_idx" ON "write_basis" USING btree ("source_id");