-- Projects › Decisions works out an order you can use, not just a ranking.
-- `plan` holds what was chosen on a board: hours a week, the day it looks to, what
-- is kept on top, the order in use ({} = untouched). `source` names what Prisms
-- scores a criterion from ('deadline', 'unblocks', …); NULL = scored by hand, as
-- every criterion made before this is. Both tables already sync with SELECT *.
ALTER TABLE "decision_boards" ADD COLUMN "plan" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_criteria" ADD COLUMN "source" text;
