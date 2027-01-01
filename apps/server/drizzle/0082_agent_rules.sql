CREATE TABLE "agent_rule_loads" (
	"rule_id" uuid NOT NULL,
	"day" date NOT NULL,
	"connection" text NOT NULL,
	CONSTRAINT "agent_rule_loads_rule_id_day_connection_pk" PRIMARY KEY("rule_id","day","connection")
);
--> statement-breakpoint
CREATE TABLE "agent_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"state" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"said" text,
	"scope_page_id" uuid,
	"goal_id" uuid,
	"goal_state" text,
	"suggestion_id" uuid,
	"item" integer NOT NULL,
	"loads_before" integer DEFAULT 0 NOT NULL,
	"same_as" uuid,
	"author_id" uuid,
	"via" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_at" timestamp with time zone
);
--> statement-breakpoint
DROP INDEX "section_suggestions_open_key";--> statement-breakpoint
ALTER TABLE "section_suggestions" ADD COLUMN "from_goal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "section_suggestions" ADD COLUMN "stacks" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "section_suggestions" ADD COLUMN "flagged" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_rule_loads" ADD CONSTRAINT "agent_rule_loads_rule_id_agent_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."agent_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rules" ADD CONSTRAINT "agent_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rules" ADD CONSTRAINT "agent_rules_suggestion_id_section_suggestions_id_fk" FOREIGN KEY ("suggestion_id") REFERENCES "public"."section_suggestions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rules" ADD CONSTRAINT "agent_rules_same_as_agent_rules_id_fk" FOREIGN KEY ("same_as") REFERENCES "public"."agent_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rules" ADD CONSTRAINT "agent_rules_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rules" ADD CONSTRAINT "agent_rules_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_rules_ws_idx" ON "agent_rules" USING btree ("workspace_id","decided_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_rules_item_key" ON "agent_rules" USING btree ("suggestion_id","item");--> statement-breakpoint
CREATE INDEX "agent_rules_same_idx" ON "agent_rules" USING btree ("same_as");--> statement-breakpoint
CREATE UNIQUE INDEX "section_suggestions_open_key" ON "section_suggestions" USING btree ("page_id","anchor","author_id","connection",coalesce(agent, '')) WHERE status = 'open' AND NOT stacks;--> statement-breakpoint
UPDATE "section_suggestions" s SET "from_goal" = true WHERE s."run_id" IS NOT NULL AND EXISTS (SELECT 1 FROM "agent_instructions" i WHERE i."page_id" = s."page_id") AND EXISTS (SELECT 1 FROM "pages" p WHERE p."id" = s."run_id");--> statement-breakpoint
UPDATE "section_suggestions" s SET "stacks" = true WHERE s."status" = 'open' AND s."connection" NOT IN ('', 'example') AND s."mode" IN ('append', 'prepend', 'insert_after', 'page_append') AND EXISTS (SELECT 1 FROM "agent_instructions" i WHERE i."page_id" = s."page_id");
