-- Track original clock-in / clock-out instants when a time entry is manually edited,
-- so edited logs can be marked with `*` and restored to their original timestamps.
ALTER TABLE "time_entries" ADD COLUMN "original_started_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "time_entries" ADD COLUMN "original_ended_at" timestamp with time zone;
