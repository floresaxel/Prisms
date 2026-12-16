-- Task IDs and task templates (Plan › Projects).
--
-- Every task and inbox capture gets a number, counted up per account, and so does
-- every template. A task made from a template also keeps the template's number:
-- "#143", or "#T3-144" when made from template T3 (core domain/task-ref.ts).
--
-- The numbers come from a trigger, so every way a row is made (the dispatcher, the
-- automations, an import, the seed) gets one, and two devices that made tasks
-- offline can never end up with the same.
ALTER TABLE "nodes" DROP CONSTRAINT "nodes_node_type_check";--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_node_type_check" CHECK ("nodes"."node_type" IN ('vision','roadmap','project','milestone','task','activity','template'));--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "ref_number" integer;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "template_id" uuid;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "template_number" integer;--> statement-breakpoint
CREATE TABLE "ref_counters" (
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"last" integer NOT NULL,
	CONSTRAINT "ref_counters_user_id_kind_pk" PRIMARY KEY("user_id","kind")
);--> statement-breakpoint
-- What is already there, oldest first; deleted tasks too, since they can be restored.
UPDATE "nodes" SET "ref_number" = o.n
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "user_id" ORDER BY "created_at", "id")::integer AS n
  FROM "nodes" WHERE "node_type" IN ('task', 'activity')
) o
WHERE "nodes"."id" = o."id";--> statement-breakpoint
INSERT INTO "ref_counters" ("user_id", "kind", "last")
SELECT "user_id", 'task', max("ref_number") FROM "nodes" WHERE "ref_number" IS NOT NULL GROUP BY "user_id";--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_task_ref" ON "nodes" ("user_id", "ref_number") WHERE "node_type" IN ('task', 'activity');--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_template_ref" ON "nodes" ("user_id", "ref_number") WHERE "node_type" = 'template';--> statement-breakpoint
-- I1 (0001), with templates: parentless, like a vision or an activity.
CREATE OR REPLACE FUNCTION enforce_node_hierarchy() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_type text;
BEGIN
  IF NEW.parent_id IS NULL THEN
    IF NEW.node_type IN ('vision', 'task', 'activity', 'template') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'E_HIERARCHY: a % requires a parent', NEW.node_type;
  END IF;

  IF NEW.node_type IN ('vision', 'activity', 'template') THEN
    RAISE EXCEPTION 'E_HIERARCHY: a % cannot have a parent', NEW.node_type;
  END IF;

  SELECT n.node_type INTO parent_type FROM nodes n WHERE n.id = NEW.parent_id;
  IF parent_type IS NULL THEN
    RAISE EXCEPTION 'E_HIERARCHY: parent % not found', NEW.parent_id;
  END IF;

  IF (NEW.node_type = 'roadmap'   AND parent_type = 'vision')
  OR (NEW.node_type = 'project'   AND parent_type = 'roadmap')
  OR (NEW.node_type = 'milestone' AND parent_type = 'project')
  OR (NEW.node_type = 'task'      AND parent_type IN ('milestone', 'project'))
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'E_HIERARCHY: a % cannot be a child of a %',
    NEW.node_type, parent_type;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION assign_ref_number() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  counted text := CASE WHEN NEW.node_type IN ('task', 'activity') THEN 'task'
                       WHEN NEW.node_type = 'template' THEN 'template' END;
  from_template integer;
BEGIN
  IF counted IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- a row already here (a replayed create, an import over it) keeps its number
    IF EXISTS (SELECT 1 FROM nodes n WHERE n.id = NEW.id) THEN
      RETURN NEW;
    END IF;
    IF NEW.template_id IS NOT NULL THEN
      SELECT n.ref_number INTO from_template FROM nodes n
      WHERE n.id = NEW.template_id AND n.user_id = NEW.user_id AND n.node_type = 'template';
      NEW.template_number := coalesce(from_template, NEW.template_number);
      -- no such template: an ordinary task
      IF NEW.template_number IS NULL THEN
        NEW.template_id := NULL;
      END IF;
    END IF;
  END IF;

  -- An imported row brings its number along: kept when nothing else here has it.
  -- (The ceiling is so a damaged file cannot use the count up.)
  IF NEW.ref_number BETWEEN 1 AND 1000000000 AND NOT EXISTS (
    SELECT 1 FROM nodes n
    WHERE n.user_id = NEW.user_id AND n.ref_number = NEW.ref_number AND n.id <> NEW.id
      AND (n.node_type = 'template') = (counted = 'template')
      AND n.node_type IN ('task', 'activity', 'template')
  ) THEN
    INSERT INTO ref_counters AS c (user_id, kind, last) VALUES (NEW.user_id, counted, NEW.ref_number)
    ON CONFLICT (user_id, kind) DO UPDATE SET last = greatest(c.last, excluded.last);
    RETURN NEW;
  END IF;

  INSERT INTO ref_counters AS c (user_id, kind, last) VALUES (NEW.user_id, counted, 1)
  ON CONFLICT (user_id, kind) DO UPDATE SET last = c.last + 1
  RETURNING last INTO NEW.ref_number;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- (a milestone turned into a task, node.retype, is numbered then)
CREATE TRIGGER nodes_ref_number
BEFORE INSERT OR UPDATE OF node_type ON nodes
FOR EACH ROW EXECUTE FUNCTION assign_ref_number();
