/**
 * What a row of an import file has to be before it is written (V-02, V-11).
 *
 * A restore writes rows past the dispatcher, so everything a command would have been
 * checked for is checked here: the shape of each column, what the database would refuse
 * (one refused row takes the whole import down with it), and the invariants the rest of
 * the server counts on. Whose rows a row points at is settled in import-restore.ts, from
 * REFERENCES below.
 *
 * Everything here is pure: a row in, what is wrong with it out.
 */
import {
  agendaPlanSchema,
  automationRuleSchema,
  blockerRuleSchema,
  breakEntrySchema,
  commandLogEntrySchema,
  decisionBoardSchema,
  decisionCriterionSchema,
  decisionScoreSchema,
  diagramGroupSchema,
  diagramLayoutSchema,
  edgeSchema,
  habitCompletionSchema,
  habitSchema,
  HABIT_STARTS_MIN,
  isSupportedHabitRrule,
  journalEntrySchema,
  MAX_COORDINATE,
  MAX_CRITERION_WEIGHT,
  MAX_DESCRIPTION_LENGTH,
  MAX_JOURNAL_CONTENT_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LEVEL_HOURS,
  MAX_LEVELS,
  MAX_PLAN_MINUTES,
  MAX_RRULE_LENGTH,
  MAX_SORT_ORDER_LENGTH,
  MAX_TARGET_HOURS,
  MAX_TITLE_LENGTH,
  nodeSchema,
  isPeriodStart,
  normalizeJournalTags,
  periodNoteSchema,
  type PeriodNote,
  scheduleBlockSchema,
  scheduleSuggestionBatchSchema,
  sprintMembershipSchema,
  sprintSchema,
  syncReviewItemSchema,
  tagAnswerSchema,
  tagPlacementSchema,
  tagSchema,
  taskStepSchema,
  timeEntrySchema,
  timezoneChangeSchema,
  userSettingsSchema,
  uuidSchema,
  validateBlockerRule,
} from '@prisms/core';
import { tables } from '@prisms/db';
import { getTableColumns } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { isKnownTimezone } from '../timezone';

import { storable } from '../storable';

export type Row = Record<string, unknown>;

/**
 * FK-dependency order for the id+hlc fact tables (parents before children). Every
 * table here carries `id`+`hlc`. The export takes every table there is, so a table
 * in neither this list nor RESTORED_APART is lost on restore
 * (restore-coverage.test.ts fails on one).
 */
export const RESTORE_ORDER = [
  // level 0 — no FK to another user table (nodes' self-FK is handled by ordering)
  'nodes',
  'tags',
  'decision_boards',
  'sprints',
  'automation_rules',
  'blocker_rules',
  'schedule_suggestion_batches',
  'sync_review_items',
  'journal_entries', // J1 — no FK; one live note per (user, entry_date)
  'period_notes', // no FK; one live note per (user, period, starts_on)
  'breaks', // those taken before breaks became blocks on the calendar (0024)
  'timezone_changes',
  'agenda_plans', // names tasks and blocks inside `slots`, not by FK: one that is gone is skipped when the plan is read
  // level 1 — FK to a level-0 table (habits/edges/blocks/entries/steps/memberships/diagrams → nodes)
  'habits',
  'edges',
  'schedule_blocks',
  'time_entries',
  'task_steps',
  'decision_criteria',
  'sprint_memberships',
  'diagram_layouts',
  'diagram_groups',
  // level 2 — FK to a level-1 table
  'habit_completions',
  'tag_placements',
  'decision_scores',
  // level 3
  'tag_answers',
] as const;
export type RestoredTable = (typeof RESTORE_ORDER)[number];

/** Worked out by the server from the rest, so what a file says about them is not taken (V-11). */
export const SERVER_OWNED = ['computed_aggregates', 'external_facts'] as const;

/** The other exported tables, and how each is put back instead (runImportRestore). */
export const RESTORED_APART = {
  user_settings: 'one row per account: keyed by user_id, no hlc',
  command_log: 'exported as command_history, and never replayed',
  computed_aggregates: 'the server recomputes them from the restored rows (aggregates.recompute)',
  external_facts: 'the server fetches them again (weather.poll)',
} as const;

const ENTITY = {
  nodes: nodeSchema,
  tags: tagSchema,
  decision_boards: decisionBoardSchema,
  sprints: sprintSchema,
  automation_rules: automationRuleSchema,
  blocker_rules: blockerRuleSchema,
  schedule_suggestion_batches: scheduleSuggestionBatchSchema,
  sync_review_items: syncReviewItemSchema,
  journal_entries: journalEntrySchema,
  period_notes: periodNoteSchema,
  breaks: breakEntrySchema,
  timezone_changes: timezoneChangeSchema,
  agenda_plans: agendaPlanSchema,
  habits: habitSchema,
  edges: edgeSchema,
  schedule_blocks: scheduleBlockSchema,
  time_entries: timeEntrySchema,
  task_steps: taskStepSchema,
  decision_criteria: decisionCriterionSchema,
  sprint_memberships: sprintMembershipSchema,
  diagram_layouts: diagramLayoutSchema,
  diagram_groups: diagramGroupSchema,
  habit_completions: habitCompletionSchema,
  tag_placements: tagPlacementSchema,
  decision_scores: decisionScoreSchema,
  tag_answers: tagAnswerSchema,
  user_settings: userSettingsSchema,
  command_log: commandLogEntrySchema,
} satisfies Record<RestoredTable | 'user_settings' | 'command_log', z.ZodObject>;
export type CheckedTable = keyof typeof ENTITY;

export const columnsOf = (name: string): Record<string, PgColumn> =>
  getTableColumns((tables as Record<string, PgTable>)[name]!) as Record<string, PgColumn>;

// --- what a row points at ------------------------------------------------------

export interface Reference {
  column: string;
  table: RestoredTable;
  /**
   * What becomes of a row pointing at something that is not this account's: `skip` leaves
   * the row out; a list of columns is set to null and the row kept. The second is for the
   * links that may outlive their target anyway (plain uuids, whose row is purged 90 days
   * after it was deleted): dropping a task, and all the time logged on it, because the
   * habit it once came from is gone would lose what the backup is for.
   */
  otherwise: 'skip' | readonly string[];
}
const needs = (column: string, table: RestoredTable): Reference => ({ column, table, otherwise: 'skip' });
const may = (column: string, table: RestoredTable, clears: readonly string[] = [column]): Reference => ({ column, table, otherwise: clears });

/** Every column that names a row of another table, or of its own, foreign key or not (import-rows.test.ts fails on one left out). */
export const REFERENCES: Partial<Record<RestoredTable, readonly Reference[]>> = {
  nodes: [needs('parent_id', 'nodes'), may('habit_id', 'habits'), may('completed_in_block_id', 'schedule_blocks'), may('template_id', 'nodes')],
  tags: [may('habit_id', 'habits')],
  habits: [needs('vision_id', 'nodes'), may('quota_node_id', 'nodes', ['quota_node_id', 'quota_minutes'])],
  edges: [needs('predecessor_id', 'nodes'), needs('successor_id', 'nodes')],
  schedule_blocks: [needs('task_id', 'nodes'), may('suggestion_batch_id', 'schedule_suggestion_batches'), may('replaces_block_id', 'schedule_blocks')],
  time_entries: [needs('task_id', 'nodes')],
  task_steps: [needs('task_id', 'nodes')],
  decision_criteria: [needs('board_id', 'decision_boards')],
  sprint_memberships: [needs('sprint_id', 'sprints'), needs('node_id', 'nodes')],
  diagram_layouts: [needs('diagram_id', 'nodes'), needs('node_id', 'nodes'), may('group_id', 'diagram_groups')],
  diagram_groups: [needs('diagram_id', 'nodes')],
  habit_completions: [needs('habit_id', 'habits')],
  tag_placements: [needs('block_id', 'schedule_blocks'), needs('tag_id', 'tags')],
  decision_scores: [needs('criterion_id', 'decision_criteria'), needs('project_id', 'nodes')],
  tag_answers: [needs('placement_id', 'tag_placements')],
};

// --- the shape of each column ----------------------------------------------------

/**
 * Postgres writes a timestamp as `2026-06-30 16:00:00.123456+00`, and that is what an
 * export holds. The same instant as ISO 8601, for checking and comparing only: the row
 * keeps its own text, which has more digits than a JS date. Anything else comes back as
 * it is, so words Postgres would read as a time ("now", "infinity") fail the check.
 */
export function pgTimestampToIso(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?)(Z|[+-]\d{2})(?::?(\d{2}))?$/.exec(value);
  if (!m) return value;
  return `${m[1]}T${m[2]}${m[3] === 'Z' ? 'Z' : `${m[3]}:${m[4] ?? '00'}`}`;
}
const ms = (value: unknown): number => Date.parse(String(pgTimestampToIso(value)));

/** Numbers the column has room for, and the lower ceilings a command keeps to (V-20). */
const COLUMN_MAX: Record<string, number> = { PgInteger: 2_147_483_647, PgSmallInt: 32_767, PgReal: 3.4e38 };
const FIELD_MAX: Record<string, number> = {
  estimate_minutes: MAX_PLAN_MINUTES,
  lag_minutes: MAX_PLAN_MINUTES,
  daily_target_minutes: MAX_PLAN_MINUTES,
  mastery_target_hours: MAX_TARGET_HOURS,
  weight: MAX_CRITERION_WEIGHT,
  x: MAX_COORDINATE,
  y: MAX_COORDINATE,
};

function columnSchema(column: PgColumn, field: z.ZodType): z.ZodType {
  if (column.columnType === 'PgTimestampString') return z.preprocess(pgTimestampToIso, field);
  if (column.columnType === 'PgDateString') {
    // Zod accepts year 0000, which Postgres date rejects with 22008 and aborts the whole restore.
    return z
      .unknown()
      .refine((v) => typeof v !== 'string' || !v.startsWith('0000-'), 'year 0000 is not a valid date')
      .pipe(field);
  }
  if (column.name === 'level_thresholds_hours') return z.array(z.number().int().min(0).max(MAX_LEVEL_HOURS)).max(MAX_LEVELS);
  if (column.name === 'sort_order') return z.string().min(1).max(MAX_SORT_ORDER_LENGTH);
  const max = FIELD_MAX[column.name] ?? COLUMN_MAX[column.columnType];
  if (max === undefined) return field;
  return z
    .unknown()
    .refine((v) => typeof v !== 'number' || Math.abs(v) <= max, `must be within ${max} of zero`)
    .pipe(field);
}

/** Each column's own check, by table; `user_id` is not in it, being the server's to set. */
const columnSchemas = Object.fromEntries(
  Object.entries(ENTITY).map(([name, entity]) => {
    const shape = entity.shape as Record<string, z.ZodType>;
    const cols = columnsOf(name);
    const kept = Object.keys(cols).filter((key) => key !== 'user_id' && shape[key] !== undefined);
    return [name, Object.fromEntries(kept.map((key) => [key, columnSchema(cols[key]!, shape[key]!)]))];
  }),
) as Record<CheckedTable, Record<string, z.ZodType>>;

const rowSchemas = Object.fromEntries(Object.entries(columnSchemas).map(([name, shape]) => [name, z.object(shape).partial()])) as Record<CheckedTable, z.ZodObject>;

/** Columns a row cannot do without: the database has no value of its own for them. */
const requiredColumns = Object.fromEntries(
  Object.keys(ENTITY).map((name) => [
    name,
    Object.entries(columnsOf(name))
      .filter(([key, c]) => c.notNull && !c.hasDefault && key !== 'user_id')
      .map(([key]) => key),
  ]),
) as Record<CheckedTable, string[]>;

/** Why one column's value cannot be written, or null. */
export function columnProblem(name: CheckedTable, column: string, value: unknown): string | null {
  const schema = columnSchemas[name][column];
  if (schema === undefined) return null;
  const parsed = schema.safeParse(value);
  if (!parsed.success) return `${column}: ${parsed.error.issues[0]?.message ?? 'not valid'}`;
  if (column === 'timezone' && !isKnownTimezone(value as string)) return `${column}: not a timezone this server knows`;
  return null;
}

// --- a row as a whole --------------------------------------------------------------

export const isObject = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const given = (v: unknown): boolean => v !== null && v !== undefined;
const rruleProblem = (rrule: unknown): string | null =>
  typeof rrule === 'string' && rrule.length <= MAX_RRULE_LENGTH && isSupportedHabitRrule(rrule) ? null : 'rrule: not a recurrence habits support';

/** The table's own rules, once every column is known to have the right shape. */
const TABLE_RULES: Partial<Record<CheckedTable, (row: Row) => string | null>> = {
  edges: (r) => (r['predecessor_id'] === r['successor_id'] ? 'an item cannot wait on itself' : null),
  habits: (r) => {
    if (given(r['quota_node_id']) !== given(r['quota_minutes']) || (given(r['quota_minutes']) && Number(r['quota_minutes']) <= 0)) return 'quota_node_id and quota_minutes go together';
    if (typeof r['starts_on'] === 'string' && r['starts_on'] < HABIT_STARTS_MIN) return `starts_on: must be on or after ${HABIT_STARTS_MIN}`;
    return rruleProblem(r['rrule']);
  },
  schedule_blocks: (r) => {
    const kind = r['block_kind'] ?? 'task';
    if ((kind === 'task') !== given(r['task_id'])) return 'task_id: a task block names its task, and no other block does';
    if (kind !== 'timeblock' && given(r['focus_tasks'])) return 'focus_tasks: only a timeblock holds focus tasks';
    if (kind === 'task' && given(r['place'])) return 'place: a task keeps its place itself';
    if (!(ms(r['ends_at']) > ms(r['starts_at']))) return 'ends_at: must be after starts_at';
    return given(r['rrule']) ? rruleProblem(r['rrule']) : null;
  },
  time_entries: (r) => (given(r['ended_at']) && !(ms(r['ended_at']) >= ms(r['started_at'])) ? 'ended_at: before started_at' : null),
  breaks: (r) => (ms(r['ended_at']) >= ms(r['started_at']) ? null : 'ended_at: before started_at'),
  period_notes: (r) => (isPeriodStart(r['period'] as PeriodNote['period'], String(r['starts_on'])) ? null : 'starts_on: not the start of such a period'),
  timezone_changes: (r) => (isKnownTimezone(String(r['to_timezone'])) ? null : 'to_timezone: not a timezone this server knows'),
  blocker_rules: (r) => {
    const checked = validateBlockerRule({ scope: r['scope'], predicate: r['predicate'] });
    return checked.ok ? null : checked.error.message;
  },
};

/** Why this row cannot be written as it is, or null. */
export function rowProblem(name: CheckedTable, row: Row): string | null {
  const parsed = rowSchemas[name].safeParse(row);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return `${issue?.path.join('.') || 'row'}: ${issue?.message ?? 'not valid'}`;
  }
  const missing = requiredColumns[name].find((key) => !given(row[key]));
  if (missing !== undefined) return `${missing}: missing`;
  return TABLE_RULES[name]?.(row) ?? null;
}

/** Text over its field's ceiling is cut there rather than losing the row it is in. */
const TEXT_MAX: Record<string, number> = {
  title: MAX_TITLE_LENGTH,
  description: MAX_DESCRIPTION_LENGTH,
  note: 10_000,
  label: MAX_LABEL_LENGTH,
  content: MAX_JOURNAL_CONTENT_LENGTH,
};
/** A review item's title quotes another one, with words around it. */
const REVIEW_TITLE_MAX = 2_000;

const lowerUuid = (v: unknown): unknown => (typeof v === 'string' && uuidSchema.safeParse(v).success ? v.toLowerCase() : v);

/**
 * The row as it will be written: known columns only, this account's, with ids in the
 * lowercase Postgres keeps them in. That last part is not tidiness: rows are looked up by
 * id in a JS map before they are written, and an id in capitals would miss there and
 * still match in the database (V-01).
 */
export function prepareRow(
  name: CheckedTable,
  row: Row,
  cols: Record<string, PgColumn>,
  userId: string,
  importDetail: Row | null,
  at: string,
): { values: Row; cut: string[] } {
  const v: Row = {};
  const cut: string[] = [];
  for (const key of Object.keys(cols)) {
    if (!(key in row)) continue;
    const value = row[key];
    const max = name === 'sync_review_items' && key === 'title' ? REVIEW_TITLE_MAX : TEXT_MAX[key];
    if (max !== undefined && typeof value === 'string' && value.length > max) {
      v[key] = value.slice(0, max);
      cut.push(key);
    } else {
      v[key] = value;
    }
  }
  v['user_id'] = userId; // R17: server-assigned ownership
  if ('id' in v) v['id'] = lowerUuid(v['id']);
  for (const ref of REFERENCES[name as RestoredTable] ?? []) if (ref.column in v) v[ref.column] = lowerUuid(v[ref.column]);
  if (name === 'schedule_blocks' && Array.isArray(v['focus_tasks'])) {
    v['focus_tasks'] = v['focus_tasks'].map(lowerUuid);
  }
  if (importDetail && 'source_kind' in cols) {
    v['source_kind'] = 'import';
    v['source_detail'] = importDetail;
    v['source_id'] = null;
  }
  if ('created_at' in cols && v['created_at'] == null) v['created_at'] = at;
  if ('updated_at' in cols && v['updated_at'] == null) v['updated_at'] = at;
  if (name === 'journal_entries') {
    // derived by the server, never taken from a client (the month a note syncs under)
    if (typeof v['entry_date'] === 'string') v['month_key'] = v['entry_date'].slice(0, 7);
  }
  if ((name === 'journal_entries' || name === 'period_notes') && Array.isArray(v['tags'])) v['tags'] = normalizeJournalTags(v['tags']);
  return { values: storable(v), cut };
}

/** An id a row can be looked up and written by. */
export const isRowId = (id: unknown): id is string => typeof id === 'string' && uuidSchema.safeParse(id).success;

/** An id as it may be quoted back: a file can put anything there. */
export const shownId = (id: unknown): string => (typeof id === 'string' ? id.slice(0, 64) : '(none)');
