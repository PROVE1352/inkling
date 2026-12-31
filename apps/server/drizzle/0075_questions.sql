CREATE TABLE "comment_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid,
	"user_id" uuid NOT NULL,
	"connection" text NOT NULL,
	"client" text,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"others" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"answer_id" uuid,
	"choice" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_notification_settings" ADD COLUMN "questions_off" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "comment_questions" ADD CONSTRAINT "comment_questions_thread_id_comments_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."comments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_questions" ADD CONSTRAINT "comment_questions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_questions" ADD CONSTRAINT "comment_questions_answer_id_comments_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."comments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comment_questions_thread_key" ON "comment_questions" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "comment_questions_connection_idx" ON "comment_questions" USING btree ("connection","created_at");--> statement-breakpoint
CREATE INDEX "comment_questions_open_user_idx" ON "comment_questions" USING btree ("user_id") WHERE answer_id IS NULL;--> statement-breakpoint
CREATE INDEX "comment_questions_open_others_idx" ON "comment_questions" USING gin ("others") WHERE answer_id IS NULL;--> statement-breakpoint
CREATE INDEX "comment_questions_answer_idx" ON "comment_questions" USING btree ("answer_id") WHERE answer_id IS NOT NULL;