-- What the weekly purge checks for every row it removes (foreign keys have no index of
-- their own), and lookups that had none: the long-session scan and the purge of old
-- commands, the rules read on every check-off, and an account's sessions and sign-ins.
-- Indexes only: no table, column, sync-rule or publication change.
CREATE INDEX IF NOT EXISTS "nodes_parent" ON "nodes" ("parent_id") WHERE "parent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "edges_predecessor_fk" ON "edges" ("predecessor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "edges_successor_fk" ON "edges" ("successor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blocks_task_fk" ON "schedule_blocks" ("task_id") WHERE "task_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entries_task_fk" ON "time_entries" ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_steps_task_fk" ON "task_steps" ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entries_ended" ON "time_entries" ("ended_at") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "command_log_applied" ON "command_log" USING brin ("applied_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automation_rules_user" ON "automation_rules" ("user_id") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blocker_rules_user" ON "blocker_rules" ("user_id") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_user" ON "session" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_user" ON "account" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "verification_identifier" ON "verification" ("identifier");
