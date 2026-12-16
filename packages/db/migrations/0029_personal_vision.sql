-- Every account has a Personal vision: built in, never deleted (core
-- graph/hierarchy.ts, `isPersonalVision`). The mark, the title and the sort order
-- mirror PERSONAL_VISION_KEY / _TITLE / _SORT_ORDER there.
--
-- It is made WITH the account, by a trigger on the auth table, so no sign-up path
-- can leave an account without one; accounts that already exist get theirs below.
CREATE UNIQUE INDEX "nodes_one_personal_vision" ON "nodes" ("user_id")
  WHERE "attributes" @> '{"personal": true}'::jsonb AND "node_type" = 'vision' AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE FUNCTION create_personal_vision(account_id text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  -- better-auth ids are uuids here (apps/server auth.ts); anything else owns no nodes
  IF account_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    RETURN;
  END IF;
  INSERT INTO nodes (id, user_id, node_type, title, sort_order, attributes, updated_at, source_kind)
  VALUES (gen_random_uuid(), account_id::uuid, 'vision', 'Personal', 'e00000', '{"personal": true}'::jsonb, now(), 'system')
  ON CONFLICT DO NOTHING;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION user_personal_vision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM create_personal_vision(NEW.id);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER user_personal_vision
AFTER INSERT ON "user"
FOR EACH ROW EXECUTE FUNCTION user_personal_vision();
--> statement-breakpoint
SELECT create_personal_vision("id") FROM "user";