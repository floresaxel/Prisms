-- Saved plans for the Agenda (Agenda › Plans): another arrangement of a week's
-- tasks, or of one day's, to fall back on. `slots` is [{task_id, block_id,
-- starts_at, minutes, put_at?}], `dates` the days the plan covers and `active_on`
-- those that follow it now. Using a plan moves the real schedule_blocks.
CREATE TABLE "agenda_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"hlc" text DEFAULT '000000000000-0000-legacy' NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"created_by_command_id" uuid,
	"last_modified_by_command_id" uuid,
	"source_kind" text DEFAULT 'legacy' NOT NULL,
	"source_id" uuid,
	"source_detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"letter" text NOT NULL,
	"name" text NOT NULL,
	"dates" jsonb NOT NULL,
	"active_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"slots" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort_order" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agenda_plans_user_idx" ON "agenda_plans" USING btree ("user_id") WHERE "agenda_plans"."deleted_at" IS NULL;--> statement-breakpoint
-- R10/S6-F4: the `powersync` publication is SCOPED (migration 0009), so a newly
-- synced table must be added explicitly or PowerSync silently delivers nothing.
-- After upgrading a LIVE deployment, restart the PowerSync container so it
-- reprocesses (docs/SELF_HOSTING.md "Upgrade notes").
ALTER PUBLICATION powersync ADD TABLE agenda_plans;
