-- A session under review can be trimmed back to the instant it started, so it
-- counts for nothing. An end may now EQUAL its start; before it is still refused.
ALTER TABLE "time_entries" DROP CONSTRAINT "entries_interval_check";
--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "entries_interval_check" CHECK ("time_entries"."ended_at" IS NULL OR "time_entries"."ended_at" >= "time_entries"."started_at");
