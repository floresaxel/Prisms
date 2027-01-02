/**
 * Entity row schemas — single source of truth for every table in
 * ARCHITECTURE.md §6.0. Field names match SQL column names exactly; the
 * Drizzle schema (packages/db, s03) must satisfy these types at compile time.
 *
 * Shape policy: schemas mirror the DDL — column types, NULLability, enums,
 * and CHECK constraints. Business invariants (§6.7) and per-command payload
 * rules live in core/src/commands (s11), never here.
 *
 * jsonb AST columns (rule conditions/actions/scope/predicate) are typed as
 * opaque JSON here by design — the row schema mirrors the jsonb column. The
 * typed §9.2 predicate AST and §9.3 action templates are validated where they
 * run: status/predicate (s05) and rules/validate (s07).
 */
import { z } from 'zod';

import {
  deviceIdSchema,
  hlcStringSchema,
  isoDateSchema,
  isoDateTimeSchema,
  jsonObjectSchema,
  jsonValueSchema,
  uuidSchema,
  type Uuid,
} from './primitives';

/**
 * Free-text title ceiling (SEC-3/F6), shared by node titles and journal titles.
 * Defined HERE rather than in `commands/payloads` because entity schemas need it
 * and payloads already imports this module — the other direction would cycle.
 */
export const MAX_TITLE_LENGTH = 500;
/** Free-text description ceiling (SEC-3/F6): node descriptions, and what an automation writes into one. */
export const MAX_DESCRIPTION_LENGTH = 20_000;

// --- number ceilings (V-20) ----------------------------------------------------
// The columns are 32-bit integers and `real`s: a larger value is refused by
// Postgres (or turns a weighted average into Infinity) long after the check that
// should have caught it. Far past any real plan, far below either.
/** Minutes of an estimate, a daily target, or the lag on a dependency (either way). */
export const MAX_PLAN_MINUTES = 1_000_000;
/** Hours toward mastering a skill. */
export const MAX_TARGET_HOURS = 1_000_000;
/** Hour marks of a skill's levels: how high one may be, and how many there may be. */
export const MAX_LEVEL_HOURS = 100_000;
export const MAX_LEVELS = 50;
export const MAX_CRITERION_WEIGHT = 1_000_000;
/** A place on a diagram, either way from its origin. */
export const MAX_COORDINATE = 1_000_000_000;

/** Provenance origin (1.3 §7.8). `legacy` = pre-migration rows ("origin unknown"). */
export const SOURCE_KINDS = ['user', 'automation', 'scheduler', 'server_job', 'import', 'system', 'legacy'] as const;
export const sourceKindSchema = z.enum(SOURCE_KINDS);
export type SourceKind = z.infer<typeof sourceKindSchema>;

/**
 * Columns every synced table carries. v1.0 base (ids, audit timestamps, soft
 * delete) PLUS the 1.3 convergence columns (R15/R16/R17, §7.1/§7.8/§7.11):
 * a per-row HLC (backs `(sort_order, hlc)` + same-field LWW), a row
 * `schema_version`, and server-assigned provenance. All server-assigned; legacy
 * rows backfill to `SYNC_ROW_DEFAULTS`.
 */
const baseRow = {
  id: uuidSchema,
  user_id: uuidSchema,
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
  deleted_at: isoDateTimeSchema.nullable(),
  hlc: hlcStringSchema,
  schema_version: z.number().int(),
  created_by_command_id: uuidSchema.nullable(),
  last_modified_by_command_id: uuidSchema.nullable(),
  source_kind: sourceKindSchema,
  source_id: uuidSchema.nullable(),
  source_detail: jsonObjectSchema,
};

/** Sentinel HLC for legacy (pre-migration) rows — sorts before any real HLC. */
export const LEGACY_HLC = '000000000000-0000-legacy';

/**
 * Default convergence-column values for a row built in-memory (automation
 * spawns, synthetic fixtures, the StatusIndex). The server assigns the real
 * values on apply; these keep pure constructors valid.
 */
export const SYNC_ROW_DEFAULTS = {
  hlc: LEGACY_HLC,
  schema_version: 1,
  created_by_command_id: null,
  last_modified_by_command_id: null,
  source_kind: 'legacy',
  source_id: null,
  source_detail: {},
} as const;

// --- THE TREE ---------------------------------------------------------------

export const NODE_TYPES = [
  'vision',
  'roadmap',
  'project',
  'milestone',
  'task',
  'activity',
  /** A reusable task blueprint (Plan › Projects). Parentless, and never a task itself. */
  'template',
] as const;
export const nodeTypeSchema = z.enum(NODE_TYPES);
export type NodeType = z.infer<typeof nodeTypeSchema>;

/** How a task was checked off: finished, or descoped as no-longer-relevant. */
export const COMPLETION_DISPOSITIONS = ['completed', 'obsolete'] as const;
export const completionDispositionSchema = z.enum(COMPLETION_DISPOSITIONS);
export type CompletionDisposition = z.infer<typeof completionDispositionSchema>;

export const nodeSchema = z.strictObject({
  ...baseRow,
  parent_id: uuidSchema.nullable(),
  node_type: nodeTypeSchema,
  title: z.string(),
  description: z.string(),
  /** Fractional index, e.g. 'a0', 'a1', 'a0V' (generation arrives in s04). */
  sort_order: z.string(),
  start_date: isoDateSchema.nullable(),
  due_date: isoDateSchema.nullable(),
  estimate_minutes: z.number().int().nullable(),
  /** FACT: NULL = not done. Only set by mutations (§6). */
  completed_at: isoDateTimeSchema.nullable(),
  /** Set with completed_at at check-off: 'completed' (default) or 'obsolete' (descoped). NULL when not done. */
  completion_disposition: completionDispositionSchema.nullable(),
  /** The committed block this task was completed in; NULL = completed unscheduled (Phase 3). */
  completed_in_block_id: uuidSchema.nullable(),
  /** Task spawned by a habit occurrence; XOR parent rule is invariant I3. */
  habit_id: uuidSchema.nullable(),
  attributes: jsonObjectSchema,
  /**
   * The number people see (domain/task-ref.ts): tasks and inbox captures count up
   * together per account, templates on their own. Given by the database on insert
   * (migration 0030) and never changed or reused; NULL on other types, and on a
   * row this device made that has not synced yet.
   */
  ref_number: z.number().int().nullable(),
  /** The template a task was made from; it may since have been deleted. */
  template_id: uuidSchema.nullable(),
  /** That template's own `ref_number`, kept on the task so its ID outlives the template. */
  template_number: z.number().int().nullable(),
});
export type Node = z.infer<typeof nodeSchema>;

// --- THE GRAPH ----------------------------------------------------------------

export const EDGE_TYPES = ['FS', 'SS', 'FF', 'SF'] as const;
export const edgeTypeSchema = z.enum(EDGE_TYPES);
export type EdgeType = z.infer<typeof edgeTypeSchema>;

export const edgeSchema = z.strictObject({
  ...baseRow,
  predecessor_id: uuidSchema,
  successor_id: uuidSchema,
  edge_type: edgeTypeSchema,
  /** May be negative (lead time); §7.1 only gates on lag > 0. */
  lag_minutes: z.number().int(),
});
export type Edge = z.infer<typeof edgeSchema>;

// --- SCHEDULING ----------------------------------------------------------------

export const ANCHOR_TYPES = ['none', 'start', 'end', 'both'] as const;
export const anchorTypeSchema = z.enum(ANCHOR_TYPES);
export type AnchorType = z.infer<typeof anchorTypeSchema>;

export const BLOCK_STATUSES = ['committed', 'suggested'] as const;
export const blockStatusSchema = z.enum(BLOCK_STATUSES);
export type BlockStatus = z.infer<typeof blockStatusSchema>;

export const BLOCK_KINDS = ['task', 'timeblock', 'break'] as const;
export const blockKindSchema = z.enum(BLOCK_KINDS);
export type BlockKind = z.infer<typeof blockKindSchema>;

/** The most tasks one focus session holds: as many as can be clocked into at once (MAX_OPEN_TIMERS). */
export const MAX_FOCUS_TASKS = 5;
/** The tasks pooled in a focus session, in the order they were added; each once. */
export const focusTasksSchema = z
  .array(uuidSchema.transform((id) => id.toLowerCase()))
  .max(MAX_FOCUS_TASKS)
  .refine((ids) => new Set(ids).size === ids.length, 'a task is in a focus session once');

/** A spot on the map with a name: where the weather is read for, and where an event or a task is. */
export const placeSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  label: z.string().max(200),
});
export type Place = z.infer<typeof placeSchema>;

/** A stored place (an object, or its JSON text): null when there is none, or it is damaged. */
export function readPlace(value: unknown): Place | null {
  let place = value;
  if (typeof value === 'string') {
    try {
      place = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  return placeSchema.safeParse(place).data ?? null;
}

export const scheduleBlockSchema = z.strictObject({
  ...baseRow,
  task_id: uuidSchema.nullable(),
  starts_at: isoDateTimeSchema,
  ends_at: isoDateTimeSchema,
  anchor_type: anchorTypeSchema,
  /** Kind of timeblock: scheduled task, non-task timeblock (blocked/custom), or logged break. */
  block_kind: blockKindSchema,
  /** Custom title / reason for non-task timeblocks (null for task timeblocks). */
  title: z.string().nullable(),
  /** Optional note/reason on any timeblock. */
  note: z.string(),
  /** True when this timeblock blocks other items and scheduling windows. */
  blocks_others: z.boolean(),
  /** Planned duration in minutes when block_kind === 'break'. */
  planned_minutes: z.number().int().min(1).max(240).nullable(),
  /**
   * All-day item (0027): spans its day's local midnight → next midnight and is
   * never busy time — the scheduler, clashes and time sums skip it.
   */
  all_day: z.boolean(),
  /** The colour picked for a timeblock on the Agenda: a vision palette id, null for none (0035). */
  color: z.string().nullable(),
  /**
   * Focus time (0042): a timeblock that holds up to MAX_FOCUS_TASKS tasks to work
   * through in its one stretch. Null for every other block; an empty list is a
   * focus session with nothing pooled yet.
   */
  focus_tasks: focusTasksSchema.nullable(),
  /** Where an event is (0045); null for nowhere in particular. A task's place is the task's own. */
  place: placeSchema.nullable(),
  /** Recurrence for habit-generated blocks (RRULE string). */
  rrule: z.string().nullable(),
  status: blockStatusSchema,
  /** e.g. 'past_due_reschedule', 'nightly_optimization'. */
  suggestion_reason: z.string().nullable(),
  /** Set when produced by a server job (§2 principle 5). */
  computed_at: isoDateTimeSchema.nullable(),
  /** Reserved for v2 calendar sync. */
  external_event_id: z.string().nullable(),
  /** Suggestion lifecycle (§7.5): the batch that proposed this block. */
  suggestion_batch_id: uuidSchema.nullable(),
  /** The flexible block this suggestion would replace on accept (§7.5). */
  replaces_block_id: uuidSchema.nullable(),
  /** Set when a newer batch supersedes this non-accepted suggestion (§7.5). */
  superseded_at: isoDateTimeSchema.nullable(),
});
export type ScheduleBlock = z.infer<typeof scheduleBlockSchema>;

/** A stored pool of focus tasks (a list, or its JSON text): null when there is none, empty when it is damaged. */
export function readFocusTasks(value: unknown): Uuid[] | null {
  if (value === null || value === undefined) return null;
  let list: unknown = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
    if (list === null) return null;
  }
  return focusTasksSchema.safeParse(list).data ?? [];
}

const NO_TASKS: readonly Uuid[] = Object.freeze([]);
/** The tasks a block gives time to: its own, or those pooled in a focus session. */
export function blockTaskIds(block: { task_id: Uuid | null; block_kind?: BlockKind; focus_tasks?: readonly Uuid[] | null }): readonly Uuid[] {
  if (block.task_id != null) return [block.task_id];
  return (block.block_kind ?? 'timeblock') === 'timeblock' ? (block.focus_tasks ?? NO_TASKS) : NO_TASKS;
}

// --- TIME TRACKING (append-only facts) -------------------------------------------

/**
 * The focus factor (§1.2): the share of a session's logged time that counted,
 * anywhere from 0 ("this session doesn't count") to 1.0 (all of it). Migration 0020
 * made the whole range legal; the clock-out review's slider still only offers 0.3 and
 * up (a UI choice, see `focus-factor.ts`), so 0 and 0.1–0.2 come from the Review tab.
 */
export const FOCUS_FACTOR_NONE = 0;
export const FOCUS_FACTOR_MAX = 1.0;
/** Within [FOCUS_FACTOR_NONE, FOCUS_FACTOR_MAX]. */
export function isFocusFactor(v: number): boolean {
  return Number.isFinite(v) && v >= FOCUS_FACTOR_NONE && v <= FOCUS_FACTOR_MAX;
}
export const focusFactorSchema = z.number().refine(isFocusFactor, { message: `focus_factor must be between ${FOCUS_FACTOR_NONE} and ${FOCUS_FACTOR_MAX}` });
export const timeEntrySchema = z.strictObject({
  ...baseRow,
  task_id: uuidSchema,
  started_at: isoDateTimeSchema,
  /** NULL = clock currently running (one open entry per user, invariant I5). */
  ended_at: isoDateTimeSchema.nullable(),
  /** Captured on first manual edit of `started_at` via `timer.adjust`; null when unedited or restored. */
  original_started_at: isoDateTimeSchema.nullable(),
  /** Captured on first manual edit of `ended_at` via `timer.adjust`; null when unedited or restored. */
  original_ended_at: isoDateTimeSchema.nullable(),
  /** True once start or end was moved by hand (`timer.adjust`); false again on restore. Shown as `*`. */
  edited: z.boolean(),
  /** CHECK (focus_factor BETWEEN 0 AND 1.0); set at clock-out review. null = not reviewed yet. */
  focus_factor: focusFactorSchema.nullable(),
  completed_session: z.boolean().nullable(),
  /** false = unplanned ad-hoc work. */
  planned: z.boolean(),
  /** For the offline double-clock-in rule (§7.4). */
  device_id: deviceIdSchema,
});
export type TimeEntry = z.infer<typeof timeEntrySchema>;

// --- HABITS & SKILLS ----------------------------------------------------------------

export const STREAK_MODES = [
  'perfect_planned',
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'yearly',
] as const;
export const streakModeSchema = z.enum(STREAK_MODES);
export type StreakMode = z.infer<typeof streakModeSchema>;

export const habitSchema = z.strictObject({
  ...baseRow,
  /** Must reference a node_type='vision' row (enforced by commands, s11). */
  vision_id: uuidSchema,
  title: z.string(),
  rrule: z.string(),
  streak_mode: streakModeSchema,
  /** Progress-ring target (e.g. 120 = 2h study). */
  daily_target_minutes: z.number().int().nullable(),
  /** e.g. 10000; NULL = plain habit, not a skill. */
  mastery_target_hours: z.number().int().nullable(),
  /** Ascending hour marks per level (ordering enforced by habit commands, s11). */
  level_thresholds_hours: z.array(z.number().int()),
  /**
   * Time quota: the vision, or a project inside the habit's vision, whose
   * clocked time counts. NULL = not a quota habit. Set together with
   * `quota_minutes` (DB CHECK); see aggregates/quota.ts.
   */
  quota_node_id: uuidSchema.nullable(),
  /** Minutes to clock under `quota_node_id` per streak period. */
  quota_minutes: z.number().int().nullable(),
  /** The day it began, when that is not the day it was made (0038). NULL = the day of `created_at`. */
  starts_on: isoDateSchema.nullable(),
});
export type Habit = z.infer<typeof habitSchema>;

export const habitCompletionSchema = z.strictObject({
  ...baseRow,
  habit_id: uuidSchema,
  /** Bucketed with the day-reset hour (§7.2 bucketDate). */
  occurrence_date: isoDateSchema,
  completed_at: isoDateTimeSchema,
});
export type HabitCompletion = z.infer<typeof habitCompletionSchema>;

// --- TAGS (confirmable event tags) ---------------------------------------------------

export const TAG_ANSWER_VALUES = ['yes', 'no'] as const;
export const tagAnswerValueSchema = z.enum(TAG_ANSWER_VALUES);
export type TagAnswerValue = z.infer<typeof tagAnswerValueSchema>;

/** Reusable tag catalog ("on time?"); placed on schedule blocks and answered yes/no. */
export const tagSchema = z.strictObject({
  ...baseRow,
  label: z.string(),
  /** NULL = global tag; non-NULL scopes it to a habit (feeds that habit's metrics later). */
  habit_id: uuidSchema.nullable(),
});
export type Tag = z.infer<typeof tagSchema>;

/** A tag placed on a schedule block — lets the tag sit pending on the event. */
export const tagPlacementSchema = z.strictObject({
  ...baseRow,
  block_id: uuidSchema,
  tag_id: uuidSchema,
});
export type TagPlacement = z.infer<typeof tagPlacementSchema>;

/** The yes/no answer fact for a placement; pending = no live (non-deleted) row. */
export const tagAnswerSchema = z.strictObject({
  ...baseRow,
  placement_id: uuidSchema,
  /** CHECK (value IN ('yes','no')). */
  value: tagAnswerValueSchema,
  /** When the user answered (a fact, so it is stored). */
  answered_at: isoDateTimeSchema,
});
export type TagAnswer = z.infer<typeof tagAnswerSchema>;

// --- DECISION MATRIX ----------------------------------------------------------------

export const decisionBoardSchema = z.strictObject({
  ...baseRow,
  title: z.string(),
  /** What the user chose on the board (aggregates/decision-plan.ts); {} = untouched. */
  plan: jsonObjectSchema,
});
export type DecisionBoard = z.infer<typeof decisionBoardSchema>;

export const decisionCriterionSchema = z.strictObject({
  ...baseRow,
  board_id: uuidSchema,
  label: z.string(),
  /** CHECK (weight > 0). */
  weight: z.number().positive(),
  /** What Prisms scores it from (CRITERION_SOURCES); null = the user scores it. */
  source: z.string().nullable(),
});
export type DecisionCriterion = z.infer<typeof decisionCriterionSchema>;

export const decisionScoreSchema = z.strictObject({
  ...baseRow,
  criterion_id: uuidSchema,
  project_id: uuidSchema,
  /** CHECK (score BETWEEN 0 AND 10). */
  score: z.number().min(0).max(10),
});
export type DecisionScore = z.infer<typeof decisionScoreSchema>;

// --- SPRINT / PRIORITIZED GROUP --------------------------------------------------------

export const sprintSchema = z.strictObject({
  ...baseRow,
  title: z.string(),
  starts_on: isoDateSchema,
  ends_on: isoDateSchema,
});
export type Sprint = z.infer<typeof sprintSchema>;

export const sprintMembershipSchema = z.strictObject({
  ...baseRow,
  sprint_id: uuidSchema,
  node_id: uuidSchema,
});
export type SprintMembership = z.infer<typeof sprintMembershipSchema>;

// --- AUTOMATION & BLOCKER RULES (declarative JSON, §9) ------------------------------------

export const AUTOMATION_TRIGGERS = ['task_completed', 'task_created'] as const;
export const automationTriggerSchema = z.enum(AUTOMATION_TRIGGERS);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

export const automationRuleSchema = z.strictObject({
  ...baseRow,
  trigger: automationTriggerSchema,
  /** §9.2 predicate AST as stored (jsonb); typed-validated in status/predicate. */
  conditions: jsonValueSchema,
  /** §9.3 spawn templates as stored (jsonb); typed-validated in rules/validate. */
  actions: jsonValueSchema,
  enabled: z.boolean(),
  /** Bumped on rule.update; recorded in spawned-row provenance (§10.2). */
  rule_version: z.number().int(),
});
export type AutomationRule = z.infer<typeof automationRuleSchema>;

export const blockerRuleSchema = z.strictObject({
  ...baseRow,
  /** Which nodes it applies to (subtree/type/tag) as stored (jsonb). */
  scope: jsonValueSchema,
  /** §9.2 AST (may reference external_facts) as stored; evaluated in status/predicate. */
  predicate: jsonValueSchema,
  /** Shown in UI: "Blocked: rain forecast". */
  label: z.string(),
  enabled: z.boolean(),
});
export type BlockerRule = z.infer<typeof blockerRuleSchema>;

// --- EXTERNAL FACTS (server-written, sync down read-only) -----------------------------------

export const externalFactSchema = z.strictObject({
  ...baseRow,
  /** e.g. 'weather_forecast'. */
  kind: z.string().min(1),
  /** e.g. 'merritt-island-fl/2026-06-12'. */
  key: z.string().min(1),
  payload: jsonValueSchema,
  computed_at: isoDateTimeSchema,
});
export type ExternalFact = z.infer<typeof externalFactSchema>;

// --- SERVER-COMPUTED CACHES -------------------------------------------------------------

export const SUBJECT_KINDS = ['habit', 'node', 'user'] as const;
export const subjectKindSchema = z.enum(SUBJECT_KINDS);
export type SubjectKind = z.infer<typeof subjectKindSchema>;

export const COMPUTED_BY = ['client', 'server'] as const;
export const computedBySchema = z.enum(COMPUTED_BY);
export type ComputedBy = z.infer<typeof computedBySchema>;

export const computedAggregateSchema = z.strictObject({
  ...baseRow,
  subject_kind: subjectKindSchema,
  /** NULL for user-level aggregates. */
  subject_id: uuidSchema.nullable(),
  /** 'practice_hours' | 'streak' | 'progress' | 'burndown_series' | 'projection' (open set). */
  metric: z.string().min(1),
  value: jsonValueSchema,
  computed_at: isoDateTimeSchema,
  computed_by: computedBySchema,
});
export type ComputedAggregate = z.infer<typeof computedAggregateSchema>;

// --- DIAGRAM PRESENTATION (never affects semantics) -------------------------------------------

export const diagramLayoutSchema = z.strictObject({
  ...baseRow,
  /** The node whose subtree the diagram shows. */
  diagram_id: uuidSchema,
  node_id: uuidSchema,
  x: z.number(),
  y: z.number(),
  group_id: uuidSchema.nullable(),
  collapsed: z.boolean(),
  /** Set when produced by the layout job (s14). */
  computed_at: isoDateTimeSchema.nullable(),
});
export type DiagramLayout = z.infer<typeof diagramLayoutSchema>;

export const diagramGroupSchema = z.strictObject({
  ...baseRow,
  diagram_id: uuidSchema,
  label: z.string(),
  color: z.string().nullable(),
});
export type DiagramGroup = z.infer<typeof diagramGroupSchema>;

// --- COMMAND LOG (audit; server-side only, not synced) ------------------------------------------

export const COMMAND_RESULTS = ['applied', 'rejected', 'noop'] as const;
export const commandResultSchema = z.enum(COMMAND_RESULTS);
export type CommandResult = z.infer<typeof commandResultSchema>;

/**
 * Note: no updated_at/deleted_at — the log is append-only (§6.0). Also the
 * server command-dedup record (§7.2d): `id` equals the client command id, so a
 * re-upload is a noop; retention.purge preserves entries < MAX_OFFLINE_HORIZON.
 */
export const commandLogEntrySchema = z.strictObject({
  /** Client-generated command id (idempotency key + dedup key, §8/§7.2d). */
  id: uuidSchema,
  user_id: uuidSchema,
  name: z.string().min(1),
  payload: jsonValueSchema,
  device_id: deviceIdSchema,
  hlc: hlcStringSchema,
  /** Command-envelope versions (§7.2f / §8). */
  command_version: z.number().int(),
  schema_version: z.number().int(),
  client_version: z.string().nullable(),
  /** Compact summary of rows created/updated/deleted/superseded/rejected (§7.2f). */
  effects: jsonValueSchema,
  /** Links follow-ups/undo/retries/backstop to their cause (§7.2f). */
  parent_command_id: uuidSchema.nullable(),
  /** Links deterministic automation output to the triggering command (§7.2f). */
  triggering_command_id: uuidSchema.nullable(),
  /** Intra-device causal dependencies (§7.2e). */
  depends_on: z.array(uuidSchema),
  applied_at: isoDateTimeSchema,
  result: commandResultSchema,
  reject_reason: z.string().nullable(),
});
export type CommandLogEntry = z.infer<typeof commandLogEntrySchema>;

// --- SETTINGS -------------------------------------------------------------------------------------

export const weatherLocationSchema = placeSchema;
export type WeatherLocation = z.infer<typeof weatherLocationSchema>;

/**
 * One stretch of reserved hours (migration 0031), as minutes from local
 * midnight. `end <= start` runs overnight (20:00 → 08:00 is start 1200, end 480).
 */
export const reservedRangeSchema = z
  .strictObject({
    start: z.number().int().min(0).max(1439),
    end: z.number().int().min(0).max(1440),
  })
  .refine((r) => r.start !== r.end, { message: 'a reserved range needs a length' });
export type ReservedRange = z.infer<typeof reservedRangeSchema>;
/** The hours work is kept out of, every day; at most a dozen stretches. */
export const reservedHoursSchema = z.array(reservedRangeSchema).max(12);
export type ReservedHours = z.infer<typeof reservedHoursSchema>;

/** Note: user_id is the PK; no id/created_at/deleted_at (§6.0). */
export const userSettingsSchema = z.strictObject({
  user_id: uuidSchema,
  /** CHECK (day_reset_hour BETWEEN 0 AND 23). */
  day_reset_hour: z.number().int().min(0).max(23),
  /** IANA zone name; validated against the platform tz db at the command boundary (s11). */
  timezone: z.string().min(1),
  weather_location: weatherLocationSchema.nullable(),
  /** Built-in automation toggle (Annex L): render the generated journal day log. DDL default true. */
  journal_day_log: z.boolean(),
  /**
   * "Use this device's timezone" (migration 0022): the account's zone follows the
   * device's (web device-timezone.ts). Off = keep the zone picked by hand. DDL default true.
   */
  timezone_follow_device: z.boolean(),
  /** Reserved hours (migration 0031): kept free of scheduled work. null = DEFAULT_RESERVED_HOURS. */
  reserved_hours: reservedHoursSchema.nullable(),
  /** Whether sessions count by their focus factor (migration 0044); off = each counts in full. DDL default true. */
  focus_factor_enabled: z.boolean(),
  updated_at: isoDateTimeSchema,
});
export type UserSettings = z.infer<typeof userSettingsSchema>;

// --- SUGGESTION BATCHES (§7.5) ---------------------------------------------------------------------

export const SUGGESTION_BATCH_SOURCES = ['past_due', 'nightly_optimize', 'manual_optimize'] as const;
export const suggestionBatchSourceSchema = z.enum(SUGGESTION_BATCH_SOURCES);
export type SuggestionBatchSource = z.infer<typeof suggestionBatchSourceSchema>;

export const scheduleSuggestionBatchSchema = z.strictObject({
  ...baseRow,
  source: suggestionBatchSourceSchema,
  horizon_start: isoDateTimeSchema,
  horizon_end: isoDateTimeSchema,
  computed_at: isoDateTimeSchema,
  /** Set when a newer batch supersedes this one in the same horizon (§7.5). */
  superseded_at: isoDateTimeSchema.nullable(),
});
export type ScheduleSuggestionBatch = z.infer<typeof scheduleSuggestionBatchSchema>;

// --- REVIEW INBOX (§7.13) --------------------------------------------------------------------------

export const REVIEW_ITEM_TYPES = [
  'command_rejection',
  'dependency_rejection',
  'hlc_conflict',
  'stale_suggestion',
  'automation_backstop',
  'automation_drift',
  'schema_version_block',
  'import_warning',
  'sync_warning',
  'long_session', // a timer ran > 6 h (confirm it) or > 12 h (auto clocked out)
] as const;
export const reviewItemTypeSchema = z.enum(REVIEW_ITEM_TYPES);
export type ReviewItemType = z.infer<typeof reviewItemTypeSchema>;

export const REVIEW_SEVERITIES = ['info', 'warning', 'error'] as const;
export const reviewSeveritySchema = z.enum(REVIEW_SEVERITIES);
export type ReviewSeverity = z.infer<typeof reviewSeveritySchema>;

export const REVIEW_STATUSES = ['open', 'resolved', 'dismissed'] as const;
export const reviewStatusSchema = z.enum(REVIEW_STATUSES);
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

export const syncReviewItemSchema = z.strictObject({
  ...baseRow,
  /** The command that produced this item, when applicable (§7.13). */
  command_id: uuidSchema.nullable(),
  item_type: reviewItemTypeSchema,
  severity: reviewSeveritySchema,
  title: z.string(),
  detail: jsonObjectSchema,
  status: reviewStatusSchema,
  resolved_at: isoDateTimeSchema.nullable(),
});
export type SyncReviewItem = z.infer<typeof syncReviewItemSchema>;

// --- JOURNAL (a note on any calendar day, §6.0) ----------------------------------------------------

/**
 * One live note per `(user_id, entry_date)` — the §7.7 partial unique index is
 * the arbiter (a soft-deleted day can be re-created). NOT a node_type: journals
 * carry no status, hierarchy, scheduling, or StatusIndex involvement. `content`
 * is CommonMark markdown text, rendered per-platform; emoji ride through as plain
 * Unicode. `month_key` is `entry_date`'s 'YYYY-MM', server-derived, and the
 * equality key of the lazy `journal_month` sync stream (§7.3) — so a fresh device
 * pulls zero journal rows until a month is viewed.
 */
export const journalEntrySchema = z.strictObject({
  ...baseRow,
  entry_date: isoDateSchema,
  /** 'YYYY-MM' of entry_date; server-derived. DDL: CHECK (month_key ~ '^[0-9]{4}-[0-9]{2}$'). */
  month_key: z.string().regex(/^\d{4}-\d{2}$/),
  /** CommonMark markdown; the cap counts UTF-16 code units (§D4). */
  content: z.string().max(100_000),
  /**
   * The day's note is read-only. SYNCED (migration 0013), so a day locked on one
   * device opens locked on every other. Per-row rather than a set in settings, so
   * locking two different days from two devices never contends — the ordinary
   * per-field HLC last-writer settles the same day being toggled from both.
   */
  locked: z.boolean(),
  /**
   * User-editable heading (migration 0014). '' = untitled, which is what every
   * note is until renamed; clients render their own default ("Untitled" on the web)
   * for those rather than storing it, so an untitled note never freezes a stale
   * literal and the date stays the note's identity regardless of the title.
   */
  title: z.string().max(MAX_TITLE_LENGTH),
  /**
   * Free-text labels for grouping and filtering notes (migration 0016), in the
   * canonical form `normalizeJournalTags` produces. [] = untagged, which is what
   * every note is until tagged.
   */
  tags: z.array(z.string().min(1).max(40)).max(20),
});
export type JournalEntry = z.infer<typeof journalEntrySchema>;

/** The stretches of days a note can be about, besides a day. */
export const NOTE_PERIODS = ['week', 'month', 'quarter'] as const;
export const notePeriodSchema = z.enum(NOTE_PERIODS);
export type NotePeriod = z.infer<typeof notePeriodSchema>;

/**
 * The note of a week, a month or a quarter (migration 0043): one live note per
 * `(user_id, period, starts_on)`. `starts_on` is the period's start as `notePeriodStart`
 * names it (a week's is its Monday, whichever day weeks begin on). A table of its own
 * and not a kind of `journal_entries`, so nothing that reads the notes of DAYS has to
 * know about it. What was completed in the period is derived (`computePeriodLog`),
 * never stored. The other fields are those of a day's note.
 */
export const periodNoteSchema = z.strictObject({
  ...baseRow,
  period: notePeriodSchema,
  starts_on: isoDateSchema,
  content: z.string().max(100_000),
  locked: z.boolean(),
  title: z.string().max(MAX_TITLE_LENGTH),
  tags: z.array(z.string().min(1).max(40)).max(20),
});
export type PeriodNote = z.infer<typeof periodNoteSchema>;

/**
 * A checklist step under a task (§6.0, W3/D4). A separate synced table — NOT a
 * node type — so steps never enter the worklist, scheduler, StatusIndex, or
 * burndown. Pure checklist: no status, schedule, or estimate. `sort_order` uses
 * the same fractional index as nodes; `task_id`'s parent must be node_type='task'
 * (dispatcher-enforced).
 */
export const taskStepSchema = z.strictObject({
  ...baseRow,
  task_id: uuidSchema,
  title: z.string(),
  done: z.boolean(),
  sort_order: z.string(),
});
export type TaskStep = z.infer<typeof taskStepSchema>;

/**
 * A finished break (migration 0018): time off the clock, taken from the clock-out
 * review and written once, when it ends (`break.log`). The journal's day log shows
 * it as an event of the day it STARTED on. `planned_minutes` is the length picked
 * on the slider, so the log can say how far over it ran.
 */
export const breakEntrySchema = z.strictObject({
  ...baseRow,
  started_at: isoDateTimeSchema,
  ended_at: isoDateTimeSchema,
  planned_minutes: z.number().int().min(1).max(240),
});
export type BreakEntry = z.infer<typeof breakEntrySchema>;

/** What moved the account's timezone: the device's own zone changed, or the user picked one. */
export const timezoneChangeCauseSchema = z.enum(['device', 'manual']);
export type TimezoneChangeCause = z.infer<typeof timezoneChangeCauseSchema>;

/**
 * A change of the account's timezone (migration 0021), written once by
 * `timezone.change`, which also sets `user_settings.timezone`. Clocked time is
 * stored as instants, so a change never adds or removes logged time; this row is
 * the record that it happened, shown in the journal day log's "All logs" list.
 */
export const timezoneChangeSchema = z.strictObject({
  ...baseRow,
  changed_at: isoDateTimeSchema,
  from_timezone: z.string().min(1).max(100),
  to_timezone: z.string().min(1).max(100),
  cause: timezoneChangeCauseSchema,
});
export type TimezoneChange = z.infer<typeof timezoneChangeSchema>;

// --- AGENDA PLANS (migration 0033) ----------------------------------------------------------------

/**
 * One task's time in a saved plan. `block_id` is the block it was copied from
 * (null once that block is gone, or for a task the plan adds). `put_at` is where
 * using the plan last put the task, which can differ from the saved time when that
 * time had passed; null when there was no room for it, absent when the plan was
 * never used. It tells a time the user changed on the calendar from one the plan
 * itself moved.
 */
export const planSlotSchema = z.strictObject({
  task_id: uuidSchema,
  block_id: uuidSchema.nullable(),
  starts_at: isoDateTimeSchema,
  minutes: z.number().int().min(1).max(1440),
  put_at: isoDateTimeSchema.nullable().optional(),
});
export type PlanSlot = z.infer<typeof planSlotSchema>;

export const planLetterSchema = z.string().regex(/^[A-Z]$/, 'a plan is lettered A to Z');
export const planNameSchema = z.string().trim().min(1).max(60);
export const planDatesSchema = z.array(isoDateSchema).min(1).max(14);
export const planActiveSchema = z.array(isoDateSchema).max(14);
export const planSlotsSchema = z.array(planSlotSchema).max(400);

/**
 * A saved plan for the Agenda: another arrangement of the tasks of a week, or of
 * one of its days. The blocks on the calendar stay the only schedule there is;
 * using a plan moves them with the ordinary block commands. `dates` are the days
 * the plan covers, `active_on` those of them that follow it now.
 */
export const agendaPlanSchema = z.strictObject({
  ...baseRow,
  letter: planLetterSchema,
  name: planNameSchema,
  dates: planDatesSchema,
  active_on: planActiveSchema,
  slots: planSlotsSchema,
  sort_order: z.string(),
});
export type AgendaPlanRow = z.infer<typeof agendaPlanSchema>;

// --- REGISTRY -------------------------------------------------------------------------------------

/** Every §6.0 table, keyed by SQL table name (s03 asserts Drizzle parity against this). */
export const entitySchemas = {
  nodes: nodeSchema,
  edges: edgeSchema,
  schedule_blocks: scheduleBlockSchema,
  time_entries: timeEntrySchema,
  habits: habitSchema,
  habit_completions: habitCompletionSchema,
  tags: tagSchema,
  tag_placements: tagPlacementSchema,
  tag_answers: tagAnswerSchema,
  decision_boards: decisionBoardSchema,
  decision_criteria: decisionCriterionSchema,
  decision_scores: decisionScoreSchema,
  sprints: sprintSchema,
  sprint_memberships: sprintMembershipSchema,
  automation_rules: automationRuleSchema,
  blocker_rules: blockerRuleSchema,
  external_facts: externalFactSchema,
  computed_aggregates: computedAggregateSchema,
  diagram_layouts: diagramLayoutSchema,
  diagram_groups: diagramGroupSchema,
  command_log: commandLogEntrySchema,
  user_settings: userSettingsSchema,
} as const;

export type EntityTable = keyof typeof entitySchemas;
