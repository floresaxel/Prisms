/**
 * retention.purge (§11, cron weekly): hard-delete rows soft-deleted more than
 * 90 days ago. Sync requires soft deletes, so rows linger with `deleted_at`
 * set; this reclaims them once no client could still need the tombstone.
 *
 * Deletes referencing tables before referenced ones (FKs are NO ACTION), and
 * purges a row only when nothing still references it — a node whose deleted
 * subtree/edges are not yet old enough waits for a later run. What references
 * what is read off the schema, so a new foreign key is waited for as well.
 */
import { tables } from '@prisms/db';
import { sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import type { JobClock } from './clock';

export const RETENTION_DAYS = 90;

/**
 * R18/§7.2d: server command-dedup records (command_log) are retained at least
 * this long. A device offline up to the horizon must never re-apply an
 * already-applied command, so the purge deletes dedup records only OLDER than
 * this and preserves anything younger.
 */
export const MAX_OFFLINE_HORIZON_DAYS = 90;

/**
 * Every soft-delete table, those that point at another before the one pointed at
 * (retention-coverage.test.ts fails on one left out). Leaving one out never reclaims its
 * tombstones, and may stop the others: a checklist step kept its task, and the database
 * refusing that one task ended the run before the command log was reached (V-21).
 */
export const PURGE_ORDER = [
  'sync_review_items',
  'journal_entries',
  'period_notes',
  'breaks',
  'timezone_changes',
  'agenda_plans',
  'push_subscriptions', // a browser's push address and keys: nothing to keep once unsubscribed
  'tag_answers',
  'tag_placements',
  'habit_completions',
  'decision_scores',
  'decision_criteria',
  'sprint_memberships',
  'diagram_layouts',
  'diagram_groups',
  'task_steps',
  'schedule_blocks',
  'schedule_suggestion_batches',
  'time_entries',
  'edges',
  'habits',
  'tags',
  'decision_boards',
  'sprints',
  'automation_rules',
  'blocker_rules',
  'external_facts',
  'computed_aggregates',
  'nodes',
] as const;

/** Every foreign key in the schema, by the table it points at. */
const pointedAtBy = new Map<string, { table: string; column: string }[]>();
for (const table of Object.values(tables) as PgTable[]) {
  const { name, foreignKeys } = getTableConfig(table);
  for (const key of foreignKeys) {
    const { columns, foreignTable } = key.reference();
    const target = getTableConfig(foreignTable).name;
    if (!pointedAtBy.has(target)) pointedAtBy.set(target, []);
    pointedAtBy.get(target)!.push({ table: name, column: columns[0]!.name });
  }
}

/** A row that something still points at, live or deleted more recently, waits for a later run. The keys are NO ACTION. */
const unreferenced = (table: string): SQL =>
  sql.join(
    (pointedAtBy.get(table) ?? []).map((from) => sql` AND NOT EXISTS (SELECT 1 FROM ${sql.identifier(from.table)} r WHERE r.${sql.identifier(from.column)} = t.id)`),
  );

export interface PurgeResult {
  cutoff: string;
  deleted: Record<string, number>;
}

export async function runRetentionPurge(
  db: PostgresJsDatabase,
  clock: JobClock,
): Promise<PurgeResult> {
  const cutoff = new Date(clock.now() - RETENTION_DAYS * 86_400_000).toISOString();
  const deleted: Record<string, number> = {};

  for (const table of PURGE_ORDER) {
    const res = await db.execute(
      sql`DELETE FROM ${sql.identifier(table)} t WHERE t.deleted_at IS NOT NULL AND t.deleted_at < ${cutoff}${unreferenced(table)}`,
    );
    deleted[table] = res.count ?? 0;
  }

  // R18/§7.2d: purge command-dedup records only PAST the offline horizon; records
  // younger than MAX_OFFLINE_HORIZON survive so a long-dormant device reconnecting
  // never re-applies an already-applied command.
  const horizonCutoff = new Date(clock.now() - MAX_OFFLINE_HORIZON_DAYS * 86_400_000).toISOString();
  const dedup = await db.execute(sql`DELETE FROM command_log WHERE applied_at < ${horizonCutoff}`);
  deleted['command_log'] = dedup.count ?? 0;

  return { cutoff, deleted };
}
