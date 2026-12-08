-- Agenda timeblocks & blocked-off time + unified breaks on schedule_blocks.
-- Existing scheduled task blocks default to block_kind = 'task' and blocks_others = false.
ALTER TABLE "schedule_blocks" ALTER COLUMN "task_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD COLUMN "block_kind" text DEFAULT 'task' NOT NULL;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD COLUMN "title" text;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD COLUMN "note" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD COLUMN "blocks_others" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD COLUMN "planned_minutes" smallint;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "blocks_kind_check" CHECK ("block_kind" IN ('task', 'timeblock', 'break'));
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "blocks_kind_task_check" CHECK (("block_kind" = 'task' AND "task_id" IS NOT NULL) OR ("block_kind" <> 'task' AND "task_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "blocks_planned_minutes_check" CHECK ("planned_minutes" IS NULL OR ("planned_minutes" BETWEEN 1 AND 240));
