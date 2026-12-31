CREATE TABLE "server_setting_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"before" text,
	"after" text,
	"secret" boolean DEFAULT false NOT NULL,
	"undo" boolean DEFAULT false NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by" uuid
);
--> statement-breakpoint
CREATE TABLE "server_settings" (
	"name" text PRIMARY KEY NOT NULL,
	"value" text,
	"sealed" text,
	"rev" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "server_setting_changes" ADD CONSTRAINT "server_setting_changes_by_users_id_fk" FOREIGN KEY ("by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_settings" ADD CONSTRAINT "server_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "server_setting_changes_by_idx" ON "server_setting_changes" USING btree ("by");--> statement-breakpoint
INSERT INTO "server_settings" ("name", "value") SELECT 'setup.done', 'upgrade' WHERE EXISTS (SELECT 1 FROM "users");
