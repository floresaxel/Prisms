-- A colour picked for an event on the Agenda (a timeblock: a task's is its own, in
-- its attributes). One of the vision palette's ids; null = no colour of its own.
ALTER TABLE "schedule_blocks" ADD COLUMN "color" text;
