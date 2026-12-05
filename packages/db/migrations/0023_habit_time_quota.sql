ALTER TABLE "habits" ADD COLUMN "quota_node_id" uuid;--> statement-breakpoint
ALTER TABLE "habits" ADD COLUMN "quota_minutes" integer;--> statement-breakpoint
ALTER TABLE "habits" ADD CONSTRAINT "habits_quota_node_id_nodes_id_fk" FOREIGN KEY ("quota_node_id") REFERENCES "public"."nodes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habits" ADD CONSTRAINT "habits_quota_check" CHECK (("habits"."quota_node_id" IS NULL AND "habits"."quota_minutes" IS NULL) OR ("habits"."quota_node_id" IS NOT NULL AND "habits"."quota_minutes" > 0));