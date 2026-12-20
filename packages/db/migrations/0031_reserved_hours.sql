-- Reserved hours (Settings › Reserved hours): the stretches of every day kept
-- free of scheduled work, as [{"start": minutes, "end": minutes}] from local
-- midnight (end <= start runs overnight). NULL = the default, 20:00 → 08:00,
-- which is exactly the 08:00–20:00 working window used until now.
ALTER TABLE "user_settings" ADD COLUMN "reserved_hours" jsonb;