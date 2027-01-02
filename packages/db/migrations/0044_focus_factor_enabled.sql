-- Settings > Focus factor: whether sessions count by the focus they were given. Off,
-- every session counts in full; time_entries.focus_factor keeps what was set, so
-- turning it back on brings it all back. On for everyone, as it always was.
ALTER TABLE "user_settings" ADD COLUMN "focus_factor_enabled" boolean DEFAULT true NOT NULL;
