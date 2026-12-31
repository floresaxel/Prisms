-- A node's parent belongs to the same account (V-02).
--
-- The trigger looked its parent up by id alone, so a row written for one account
-- could hang under another account's node: that node could then never be purged,
-- and whatever walks up the tree would cross into it. The parent now has to be this
-- account's own; one that is not reads as missing, whoever has it.
--
-- Rows already in place are not touched: the trigger runs on what is written next.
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

  SELECT n.node_type INTO parent_type FROM nodes n WHERE n.id = NEW.parent_id AND n.user_id = NEW.user_id;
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
