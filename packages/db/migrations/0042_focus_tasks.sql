-- Focus time on the Agenda: a timeblock that holds up to five tasks to work through
-- in its one stretch. `focus_tasks` is their ids, in the order they were added; null
-- for every other block, [] for a session with nothing pooled yet. (No foreign key
-- reaches into a list: an id whose task is gone is passed over when it is read.)
ALTER TABLE "schedule_blocks" ADD COLUMN "focus_tasks" jsonb;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "blocks_focus_tasks_check" CHECK ("focus_tasks" IS NULL OR CASE WHEN jsonb_typeof("focus_tasks") = 'array' THEN jsonb_array_length("focus_tasks") <= 5 ELSE false END);