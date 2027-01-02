-- The Journal's week, month and quarter notes: one live note per account, kind of
-- period and start. `starts_on` is a week's Monday (also where weeks begin on Sunday:
-- both hold the same one), the 1st of a month, or the 1st of a quarter. What was
-- completed in the period is worked out from the facts when it is shown, never stored.
CREATE TABLE "period_notes" (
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
	"period" text NOT NULL,
	"starts_on" date NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "period_notes_starts_on_check" CHECK (CASE "period" WHEN 'week' THEN EXTRACT(ISODOW FROM "starts_on") = 1 WHEN 'month' THEN EXTRACT(DAY FROM "starts_on") = 1 WHEN 'quarter' THEN EXTRACT(DAY FROM "starts_on") = 1 AND EXTRACT(MONTH FROM "starts_on") IN (1, 4, 7, 10) ELSE false END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "period_notes_user_period_uq" ON "period_notes" USING btree ("user_id","period","starts_on") WHERE "period_notes"."deleted_at" IS NULL;--> statement-breakpoint
-- R10/S6-F4: the `powersync` publication is SCOPED (migration 0009), so a newly
-- synced table must be added explicitly or PowerSync silently delivers nothing.
-- After upgrading a LIVE deployment, restart the PowerSync container so it
-- reprocesses (docs/SELF_HOSTING.md "Upgrade notes").
ALTER PUBLICATION powersync ADD TABLE period_notes;
