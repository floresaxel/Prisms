-- All-day scheduled items (Agenda header row, like a calendar's all-day lane).
-- An all-day block spans local midnight → next local midnight of its day and
-- never counts as busy time; existing blocks are timed.
ALTER TABLE "schedule_blocks" ADD COLUMN "all_day" boolean DEFAULT false NOT NULL;
