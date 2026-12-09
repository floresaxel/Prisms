-- A plain flag for "this session's start or end was edited by hand", shown as `*`
-- beside the session. The original_* instants stay for "Restore original".
ALTER TABLE "time_entries" ADD COLUMN "edited" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "time_entries" SET "edited" = true
WHERE ("original_started_at" IS NOT NULL AND "original_started_at" <> "started_at")
   OR ("original_ended_at" IS NOT NULL AND ("ended_at" IS NULL OR "original_ended_at" <> "ended_at"));