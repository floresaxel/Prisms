-- Where an event is: {lat, lon, label}, the shape user_settings.weather_location has,
-- so My Day can show that place's own weather. Null for a block that is nowhere in
-- particular. (A task keeps its place in its attributes, whichever block it is in.)
ALTER TABLE "schedule_blocks" ADD COLUMN "place" jsonb;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "blocks_place_check" CHECK ("place" IS NULL OR jsonb_typeof("place") = 'object');