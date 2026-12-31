-- The day a habit began, when it was kept before it was added here. NULL = the day it
-- was made, as before. Streaks, history and completion rates count from this day.
ALTER TABLE "habits" ADD COLUMN "starts_on" date;
