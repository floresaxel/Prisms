-- The Personal vision's auto-created roadmap is called "Personal Projects", not
-- "Direct projects" (core graph/hierarchy.ts, PERSONAL_PROJECTS_ROADMAP_TITLE).
-- New ones get the name when they are made; this renames the ones already there.
UPDATE "nodes" AS r
SET "title" = 'Personal Projects', "updated_at" = now()
FROM "nodes" AS v
WHERE r."parent_id" = v."id"
  AND r."node_type" = 'roadmap'
  AND r."attributes" @> '{"implicit_default": true}'::jsonb
  AND r."title" = 'Direct projects'
  AND v."node_type" = 'vision'
  AND v."attributes" @> '{"personal": true}'::jsonb;
