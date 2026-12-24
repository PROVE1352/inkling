CREATE TABLE "discord_channel_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"guild_id" text,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"page_id" uuid NOT NULL,
	"block_id" text,
	"heading" text,
	"position" text DEFAULT 'bottom' NOT NULL,
	"show_meta" text DEFAULT '1' NOT NULL,
	"enabled" text DEFAULT '1' NOT NULL,
	"last_message_id" text,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discord_integrations" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"bot_token" text NOT NULL,
	"bot_token_hint" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"bot_name" text,
	"enabled" text DEFAULT '1' NOT NULL,
	"blocked_reason" text,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discord_messages" (
	"link_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"state" text DEFAULT 'claimed' NOT NULL,
	"block_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discord_messages_link_id_message_id_pk" PRIMARY KEY("link_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "incoming_hooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_hint" text NOT NULL,
	"page_id" uuid NOT NULL,
	"block_id" text,
	"heading" text,
	"position" text DEFAULT 'bottom' NOT NULL,
	"show_meta" text DEFAULT '1' NOT NULL,
	"enabled" text DEFAULT '1' NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_error" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_page_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_subtree" text DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_block_id" text;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "target_heading" text;--> statement-breakpoint
ALTER TABLE "discord_channel_links" ADD CONSTRAINT "discord_channel_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_channel_links" ADD CONSTRAINT "discord_channel_links_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_channel_links" ADD CONSTRAINT "discord_channel_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_integrations" ADD CONSTRAINT "discord_integrations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_integrations" ADD CONSTRAINT "discord_integrations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_messages" ADD CONSTRAINT "discord_messages_link_id_discord_channel_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."discord_channel_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_hooks" ADD CONSTRAINT "incoming_hooks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_hooks" ADD CONSTRAINT "incoming_hooks_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_hooks" ADD CONSTRAINT "incoming_hooks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "discord_channel_links_ws_idx" ON "discord_channel_links" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "discord_channel_links_page_idx" ON "discord_channel_links" USING btree ("page_id");--> statement-breakpoint
CREATE UNIQUE INDEX "discord_channel_links_uq" ON "discord_channel_links" USING btree ("workspace_id","channel_id","page_id",coalesce("block_id", ''));--> statement-breakpoint
CREATE UNIQUE INDEX "incoming_hooks_token_idx" ON "incoming_hooks" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "incoming_hooks_ws_idx" ON "incoming_hooks" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "incoming_hooks_page_idx" ON "incoming_hooks" USING btree ("page_id");--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD CONSTRAINT "workspace_webhooks_target_page_id_pages_id_fk" FOREIGN KEY ("target_page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_webhooks_target_idx" ON "workspace_webhooks" USING btree ("target_page_id") WHERE "workspace_webhooks"."target_page_id" IS NOT NULL;