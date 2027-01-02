/**
 * The complete §8.1 mutation catalog as Zod payload schemas — the single
 * source of truth shared by client and server (§3, §8). Every schema is a
 * `strictObject`, so a payload can only ever carry the fields the verb names:
 * there is no generic "update entity" endpoint and a full-row write is
 * impossible by construction (principle 8; DoD schema test).
 *
 * Invariant checks (§6.7) are NOT here — they need the surrounding fact set
 * and live in invariants.ts. These schemas are pure shape + range validation.
 */
import { z } from 'zod';

import { CRITERION_SOURCES, decisionPlanSchema } from '../aggregates/decision-plan';
import { isSupportedHabitRrule } from '../aggregates/occurrences';
import {
  anchorTypeSchema,
  blockKindSchema,
  completionDispositionSchema,
  edgeTypeSchema,
  focusFactorSchema,
  focusTasksSchema,
  placeSchema,
  MAX_COORDINATE,
  MAX_CRITERION_WEIGHT,
  MAX_DESCRIPTION_LENGTH,
  MAX_LEVEL_HOURS,
  MAX_LEVELS,
  MAX_PLAN_MINUTES,
  MAX_TARGET_HOURS,
  MAX_TITLE_LENGTH,
  nodeTypeSchema,
  notePeriodSchema,
  planActiveSchema,
  planDatesSchema,
  planLetterSchema,
  planNameSchema,
  planSlotsSchema,
  streakModeSchema,
  tagAnswerValueSchema,
  timezoneChangeCauseSchema,
} from '../domain/entities';
import { boundedJsonObjectSchema, boundedJsonSchema, isoDateSchema, isoDateTimeSchema, uuidSchema } from '../domain/primitives';
import { isPeriodStart } from '../journal/periods';
import { settingsUpdateSchema } from './settings';

const idOnly = z.strictObject({ id: uuidSchema });

// --- field length ceilings (SEC-3/F6) ---------------------------------------
// Before this, only `journal.content` was bounded; every other free-text field
// was limited solely by the 2 MB request body. That let one upload store ~2 MB
// in a single `title`, which then rides every sync-down to every device — and,
// worse, becomes the SUBJECT a blocker rule's `matches` regex is tested against
// (SEC-4/F2), where input length is what turns backtracking into an outage.
// These are generous next to real use; they exist to have a ceiling at all.
// MAX_TITLE_LENGTH and MAX_DESCRIPTION_LENGTH live in domain/entities (the entity
// schemas and the automation templates need them too, and this module already imports
// that one — see the note there).
export const MAX_LABEL_LENGTH = 200;
/** Fractional index keys (§7.10a) — a handful of chars in practice. */
export const MAX_SORT_ORDER_LENGTH = 200;
/** A recurrence rule is one line of RFC 5545 text. */
export const MAX_RRULE_LENGTH = 500;
/** Nodes touched by one `layout.renormalize_order` — each costs a query + an update. */
export const MAX_RENORMALIZE_NODES = 1_000;

const titleSchema = z.string().max(MAX_TITLE_LENGTH);
const descriptionSchema = z.string().max(MAX_DESCRIPTION_LENGTH);
const labelSchema = z.string().max(MAX_LABEL_LENGTH);
const sortOrderSchema = z.string().min(1).max(MAX_SORT_ORDER_LENGTH);
const minutesSchema = z.number().int().positive().max(MAX_PLAN_MINUTES);
const targetHoursSchema = z.number().int().positive().max(MAX_TARGET_HOURS);
const levelHoursSchema = z.array(z.number().int().nonnegative().max(MAX_LEVEL_HOURS)).max(MAX_LEVELS);
const weightSchema = z.number().positive().max(MAX_CRITERION_WEIGHT);
const coordinateSchema = z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE);
// SEC-4/F7: reject an unparseable or sub-daily recurrence at the boundary. A
// FREQ=SECONDLY habit expands to tens of millions of dates in the nightly
// all-users recompute, so it must never reach storage.
const rruleSchema = z
  .string()
  .min(1)
  .max(MAX_RRULE_LENGTH)
  .refine(isSupportedHabitRrule, 'unsupported recurrence rule (habits support YEARLY, MONTHLY, WEEKLY or DAILY)');

// --- nodes (the tree) -------------------------------------------------------

export const nodeCreateSchema = z.strictObject({
  id: uuidSchema,
  node_type: nodeTypeSchema,
  title: titleSchema,
  sort_order: sortOrderSchema,
  parent_id: uuidSchema.nullable().optional(),
  habit_id: uuidSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  start_date: isoDateSchema.nullable().optional(),
  due_date: isoDateSchema.nullable().optional(),
  estimate_minutes: minutesSchema.nullable().optional(),
  attributes: boundedJsonObjectSchema.optional(),
  /** The template a task is made from: its number becomes part of the task's ID. */
  template_id: uuidSchema.optional(),
});

export const nodeRenameSchema = z.strictObject({ id: uuidSchema, title: titleSchema });
export const nodeSetDescriptionSchema = z.strictObject({ id: uuidSchema, description: descriptionSchema });
/**
 * The type-specific extras bag (a vision's colour + horizon today). REPLACES the
 * whole object rather than merging keys, so the column stays one LWW field and a
 * concurrent edit resolves as a whole bag instead of half of each — the caller
 * sends the attributes it wants the node to end up with. Bounded by the same
 * schema `node.create` already accepts for this column, so it grants no reach a
 * create did not already have.
 */
export const nodeSetAttributesSchema = z.strictObject({ id: uuidSchema, attributes: boundedJsonObjectSchema });
export const nodeMoveSchema = z.strictObject({
  id: uuidSchema,
  new_parent_id: uuidSchema.nullable(),
  sort_order: sortOrderSchema,
});
export const nodeRetypeSchema = z.strictObject({ id: uuidSchema, node_type: nodeTypeSchema });
export const nodeSetDatesSchema = z
  .strictObject({
    id: uuidSchema,
    start_date: isoDateSchema.nullable().optional(),
    due_date: isoDateSchema.nullable().optional(),
  })
  .refine((p) => 'start_date' in p || 'due_date' in p, 'set_dates needs at least one date');
export const nodeSetEstimateSchema = z.strictObject({
  id: uuidSchema,
  estimate_minutes: minutesSchema.nullable(),
});
export const nodeReorderSchema = z.strictObject({ id: uuidSchema, sort_order: sortOrderSchema });
export const nodeCheckOffSchema = z.strictObject({
  id: uuidSchema,
  completed_at: isoDateTimeSchema,
  // optional for back-compat (§16): absent ⇒ server defaults to 'completed'.
  disposition: completionDispositionSchema.optional(),
  // optional (§16): the block this was completed in; null/absent ⇒ unscheduled.
  completed_in_block_id: uuidSchema.nullable().optional(),
});
export const nodeUncheckSchema = idOnly;
export const nodeSoftDeleteSchema = idOnly;
// the inverse of node.soft_delete: brings back the node and what its cascade took
export const nodeRestoreSchema = idOnly;

export const activityPromoteSchema = z
  .strictObject({
    id: uuidSchema,
    parent_id: uuidSchema.optional(),
    habit_id: uuidSchema.optional(),
  })
  .refine(
    (p) => (p.parent_id === undefined) !== (p.habit_id === undefined),
    'activity.promote needs exactly one of parent_id or habit_id (I3)',
  );

// --- edges (the graph) ------------------------------------------------------

export const edgeCreateSchema = z.strictObject({
  id: uuidSchema,
  predecessor_id: uuidSchema,
  successor_id: uuidSchema,
  edge_type: edgeTypeSchema.optional(),
  lag_minutes: z.number().int().min(-MAX_PLAN_MINUTES).max(MAX_PLAN_MINUTES).optional(),
});
export const edgeDeleteSchema = idOnly;

// --- schedule blocks --------------------------------------------------------

const blockNoteSchema = z.string().max(10_000);
const blockTitleSchema = z.string().trim().min(1).max(MAX_TITLE_LENGTH);

/** A colour from the vision palette, by its id (null: none). */
const blockColorSchema = z.string().regex(/^[a-z][a-z-]{0,23}$/).nullable();

export const blockCreateSchema = z
  .strictObject({
    id: uuidSchema,
    task_id: uuidSchema.nullable().optional(),
    starts_at: isoDateTimeSchema,
    ends_at: isoDateTimeSchema,
    anchor_type: anchorTypeSchema.optional(),
    block_kind: blockKindSchema.optional(),
    title: blockTitleSchema.nullable().optional(),
    note: blockNoteSchema.optional(),
    blocks_others: z.boolean().optional(),
    planned_minutes: z.number().int().min(1).max(240).nullable().optional(),
    all_day: z.boolean().optional(),
    color: blockColorSchema.optional(),
    /** Given (even empty), the timeblock is focus time holding these tasks. */
    focus_tasks: focusTasksSchema.nullable().optional(),
    /** Where it is; a task's own block has none (the task does). */
    place: placeSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const kind = data.block_kind ?? (data.task_id ? 'task' : 'timeblock');
    if (kind !== 'timeblock' && data.focus_tasks != null) {
      ctx.addIssue({ code: 'custom', path: ['focus_tasks'], message: 'only a timeblock holds focus tasks' });
    }
    if (kind === 'task') {
      if (data.place != null) ctx.addIssue({ code: 'custom', path: ['place'], message: 'a task keeps its place itself' });
      if (!data.task_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['task_id'],
          message: 'a task timeblock requires task_id',
        });
      }
      if (data.title != null) {
        ctx.addIssue({
          code: 'custom',
          path: ['title'],
          message: 'a task timeblock derives its title from the task',
        });
      }
      return;
    }
    if (data.task_id != null) {
      ctx.addIssue({
        code: 'custom',
        path: ['task_id'],
        message: 'non-task timeblocks cannot link a task_id',
      });
    }
    if (kind === 'timeblock' && (!data.title || data.title.trim().length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['title'],
        message: 'non-task timeblock requires a title or reason',
      });
    }
  });
export const blockMoveSchema = z.strictObject({
  id: uuidSchema,
  starts_at: isoDateTimeSchema,
  ends_at: isoDateTimeSchema,
  /** Present when the move crosses between the all-day row and the timed grid. */
  all_day: z.boolean().optional(),
});
export const blockUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    task_id: uuidSchema.nullable().optional(),
    block_kind: blockKindSchema.optional(),
    title: blockTitleSchema.nullable().optional(),
    note: blockNoteSchema.optional(),
    blocks_others: z.boolean().optional(),
    starts_at: isoDateTimeSchema.optional(),
    ends_at: isoDateTimeSchema.optional(),
    anchor_type: anchorTypeSchema.optional(),
    color: blockColorSchema.optional(),
    /** The whole pool, as it should be now; null makes it an ordinary timeblock again. */
    focus_tasks: focusTasksSchema.nullable().optional(),
    /** Null takes the place off again. */
    place: placeSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.focus_tasks != null && ((data.block_kind !== undefined && data.block_kind !== 'timeblock') || data.task_id != null)) {
      ctx.addIssue({ code: 'custom', path: ['focus_tasks'], message: 'only a timeblock holds focus tasks' });
    }
    if (data.block_kind === 'task' && data.task_id === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['task_id'],
        message: 'switching to a task timeblock requires task_id',
      });
    }
    if (data.block_kind && data.block_kind !== 'task' && data.task_id != null) {
      ctx.addIssue({
        code: 'custom',
        path: ['task_id'],
        message: 'non-task timeblocks cannot set task_id',
      });
    }
    if (data.block_kind === 'timeblock' && data.title === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['title'],
        message: 'non-task timeblock requires a title or reason',
      });
    }
    if ((data.starts_at === undefined) !== (data.ends_at === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['starts_at'],
        message: 'starts_at and ends_at must be supplied together when updating times',
      });
    }
  });
export const blockSetAnchorSchema = z.strictObject({ id: uuidSchema, anchor_type: anchorTypeSchema });
export const blockDeleteSchema = idOnly;
export const blockAcceptSuggestionSchema = idOnly;
export const blockRejectSuggestionSchema = idOnly;

// --- time tracking ----------------------------------------------------------

export const timerClockInSchema = z.strictObject({
  entry_id: uuidSchema,
  task_id: uuidSchema,
  started_at: isoDateTimeSchema,
  planned: z.boolean().optional(),
  /** §8: override the blocked-task guard (ongoing then wins precedence). */
  force: z.boolean().optional(),
});
export const timerClockOutSchema = z.strictObject({ entry_id: uuidSchema, ended_at: isoDateTimeSchema });
/** Correct when a session started/ended, or restore the original recorded timestamps. */
export const timerAdjustSchema = z
  .strictObject({
    entry_id: uuidSchema,
    /** Move the start (task details › time log); a running session may move its start too. */
    started_at: isoDateTimeSchema.optional(),
    /** Move the end of a CLOSED session (long-session review, time log). */
    ended_at: isoDateTimeSchema.optional(),
    /** Restore original_started_at / original_ended_at and clear the edited markers. */
    restore: z.literal(true).optional(),
  })
  .refine(
    (p) => (p.restore === true ? p.started_at === undefined && p.ended_at === undefined : p.started_at !== undefined || p.ended_at !== undefined),
    'timer.adjust needs started_at/ended_at, or restore: true alone',
  );
/** Remove one CLOSED session from the log (task details › time log); soft delete. */
export const timerDeleteSchema = z.strictObject({ entry_id: uuidSchema });
export const timerReviewSchema = z.strictObject({
  entry_id: uuidSchema,
  /** 0 = the session does not count … 1.0 = all of it. */
  focus_factor: focusFactorSchema,
  completed_session: z.boolean(),
});
/**
 * A finished break, written once when it ends (clock back in, end it, or the
 * auto-close 10 min past its end). The client mints `id`; a replay converges on
 * the same row. The journal's day log shows it — never as note text.
 */
export const breakLogSchema = z.strictObject({
  id: uuidSchema,
  started_at: isoDateTimeSchema,
  ended_at: isoDateTimeSchema,
  planned_minutes: z.number().int().min(1).max(240),
});
/**
 * The account's timezone changes: sets `user_settings.timezone` (last write wins,
 * like `settings.update`) AND records the change (`timezone_changes`) so the day
 * log can say when it happened. Sent when the device's zone changes, and when the
 * user picks a zone. The client mints `id`; a replay converges on the same row.
 * Clocked time is unaffected — entries are instants, not wall-clock times.
 */
export const timezoneChangePayloadSchema = z.strictObject({
  id: uuidSchema,
  changed_at: isoDateTimeSchema,
  // SEC-3/F6: an IANA zone name is short ('America/Argentina/Buenos_Aires' is 30).
  from_timezone: z.string().min(1).max(100),
  to_timezone: z.string().min(1).max(100),
  cause: timezoneChangeCauseSchema,
});

// --- habits & skills --------------------------------------------------------

/** Up to a year of clocked time per period (yearly quota). */
const quotaMinutesSchema = z.number().int().min(1).max(366 * 24 * 60);
/** quota_node_id and quota_minutes travel together: both given (set or cleared) or neither. */
function quotaPaired(p: { quota_node_id?: string | null; quota_minutes?: number | null }): boolean {
  const hasNode = p.quota_node_id !== undefined;
  const hasMinutes = p.quota_minutes !== undefined;
  if (hasNode !== hasMinutes) return false;
  return (p.quota_node_id ?? null) === null ? (p.quota_minutes ?? null) === null : (p.quota_minutes ?? null) !== null;
}

/**
 * The day a habit began, when it was kept before it was added here; null = the day it was made.
 * Bounded below because a streak walks every period since (that it is not ahead is the dispatcher's
 * check: a payload knows no clock).
 */
export const HABIT_STARTS_MIN = '1970-01-01';
const habitStartsOnSchema = isoDateSchema.refine((d) => d >= HABIT_STARTS_MIN, `a habit starts on ${HABIT_STARTS_MIN} at the earliest`);

export const habitCreateSchema = z.strictObject({
  id: uuidSchema,
  vision_id: uuidSchema,
  title: titleSchema,
  rrule: rruleSchema,
  streak_mode: streakModeSchema,
  daily_target_minutes: minutesSchema.nullable().optional(),
  mastery_target_hours: targetHoursSchema.nullable().optional(),
  level_thresholds_hours: levelHoursSchema.optional(),
  /** Time quota (both or neither): the vision or a project inside it, and minutes per period. */
  quota_node_id: uuidSchema.nullable().optional(),
  quota_minutes: quotaMinutesSchema.nullable().optional(),
  starts_on: habitStartsOnSchema.nullable().optional(),
}).refine(quotaPaired, 'quota_node_id and quota_minutes are set together');
export const habitUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    title: titleSchema.optional(),
    rrule: rruleSchema.optional(),
    streak_mode: streakModeSchema.optional(),
    daily_target_minutes: minutesSchema.nullable().optional(),
    mastery_target_hours: targetHoursSchema.nullable().optional(),
    level_thresholds_hours: levelHoursSchema.optional(),
    quota_node_id: uuidSchema.nullable().optional(),
    quota_minutes: quotaMinutesSchema.nullable().optional(),
    starts_on: habitStartsOnSchema.nullable().optional(),
  })
  .refine((p) => Object.keys(p).length > 1, 'habit.update needs at least one field')
  .refine(quotaPaired, 'quota_node_id and quota_minutes are set together');
export const habitDeleteSchema = idOnly;
export const habitCheckOffSchema = z.strictObject({
  id: uuidSchema,
  habit_id: uuidSchema,
  occurrence_date: isoDateSchema,
  completed_at: isoDateTimeSchema,
});
/** Take a check-off back (the completion row's id): a mis-tap, or a past day fixed the other way. */
export const habitUncheckSchema = idOnly;

// --- sprints ----------------------------------------------------------------

export const sprintCreateSchema = z.strictObject({
  id: uuidSchema,
  title: titleSchema,
  starts_on: isoDateSchema,
  ends_on: isoDateSchema,
});
export const sprintAddNodeSchema = z.strictObject({
  id: uuidSchema,
  sprint_id: uuidSchema,
  node_id: uuidSchema,
});
export const sprintRemoveNodeSchema = idOnly; // membership row id
export const sprintDeleteSchema = idOnly;

// --- decision board ---------------------------------------------------------

export const boardCreateSchema = z.strictObject({ id: uuidSchema, title: titleSchema });
/** A board's name, or what was chosen on it (the whole plan: one LWW field, replaced, never merged). */
export const boardUpdateSchema = z
  .strictObject({ id: uuidSchema, title: titleSchema.optional(), plan: decisionPlanSchema.optional() })
  .refine((p) => Object.keys(p).length > 1, 'board.update needs at least one field');
export const criterionCreateSchema = z.strictObject({
  id: uuidSchema,
  board_id: uuidSchema,
  label: labelSchema,
  weight: weightSchema,
  /** What Prisms scores it from; absent = the user does. */
  source: z.enum(CRITERION_SOURCES).optional(),
});
export const criterionRenameSchema = z.strictObject({ id: uuidSchema, label: labelSchema });
/** Take a criterion off its board, with every score given on it. */
export const criterionDeleteSchema = idOnly;
export const criterionSetWeightSchema = z.strictObject({ id: uuidSchema, weight: weightSchema });
export const scoreSetSchema = z.strictObject({
  id: uuidSchema,
  criterion_id: uuidSchema,
  project_id: uuidSchema,
  score: z.number().min(0).max(10),
});

// --- tags (confirmable event tags) ------------------------------------------

export const tagCreateSchema = z.strictObject({
  id: uuidSchema,
  label: labelSchema,
  habit_id: uuidSchema.nullable().optional(),
});
export const tagRenameSchema = z.strictObject({ id: uuidSchema, label: labelSchema });
export const tagDeleteSchema = idOnly;
export const tagPlaceSchema = z.strictObject({
  id: uuidSchema,
  block_id: uuidSchema,
  tag_id: uuidSchema,
});
export const tagUnplaceSchema = idOnly; // placement row id
// Upsert keyed by placement_id (the score.set shape); carries the client row id
// so client and server converge. Named *Payload to avoid colliding with the
// entity `tagAnswerSchema` at the barrel.
export const tagAnswerPayloadSchema = z.strictObject({
  id: uuidSchema,
  placement_id: uuidSchema,
  value: tagAnswerValueSchema,
  answered_at: isoDateTimeSchema,
});
export const tagClearAnswerSchema = idOnly; // answer row id

// --- journal (a note on any calendar day) -----------------------------------
// Upsert keyed by entry_date (the tag.answer shape): carries the client row id
// so two devices writing the same day converge. `month_key` is server-derived
// (entry_date.slice(0,7)), NEVER in the payload. Emoji are plain Unicode; the
// 100k cap counts UTF-16 code units (§D4).
export const journalWriteSchema = z.strictObject({
  id: uuidSchema,
  entry_date: isoDateSchema,
  content: z.string().max(100_000),
});
/**
 * Add a line to the end of a day's note — an automatic log entry (a finished
 * break), not an edit. Its own verb because the SERVER appends to whatever the
 * note holds: a `journal.write` of "local text + line" from a device that has not
 * synced that day yet would replace prose written elsewhere. `id` mints the row
 * when the day has no note; an existing note keeps its own id.
 */
export const journalAppendSchema = z.strictObject({
  id: uuidSchema,
  entry_date: isoDateSchema,
  text: z.string().min(1).max(2_000),
});
export const journalDeleteSchema = idOnly; // journal entry row id
/**
 * Lock/unlock a day's note (read-only). Same upsert-by-day shape as
 * `journal.write` — a day can be locked before it has any prose, which mints the
 * row — and deliberately a SEPARATE verb from the content write: locking is not
 * an edit, so the two fields resolve independently under per-field LWW.
 */
/**
 * Lock/unlock a day's note (read-only). Like `journal.set_title` it acts on a row
 * that already exists and never mints one: a note with no text is not stored at
 * all, and there is nothing to protect on a day that holds nothing.
 */
export const journalSetLockedSchema = z.strictObject({
  id: uuidSchema,
  locked: z.boolean(),
});
/**
 * Rename a day's note. '' clears it back to untitled (the client then renders
 * its own default). A separate verb from `journal.write` so the
 * heading and the prose resolve independently under per-field LWW — renaming on
 * one device never rolls back an edit made on another.
 *
 * Unlike `journal.set_locked` this does NOT carry `entry_date`: a title belongs
 * to a note that already exists, and an empty note is not stored at all, so
 * there is no row to mint.
 */
export const journalSetTitleSchema = z.strictObject({
  id: uuidSchema,
  title: titleSchema,
});
/**
 * Replace a note's tag list. Like `journal.set_title` it acts on an existing row
 * and never mints one (an empty note is not stored), and it is its own verb so
 * tagging on one device never rolls back prose written on another. The list is
 * ONE last-writer-wins field — two devices tagging the same note converge on one
 * device's list rather than a union nobody typed. The server re-normalises it
 * (`normalizeJournalTags`) so a hand-built payload cannot store non-canonical tags.
 */
export const journalSetTagsSchema = z.strictObject({
  id: uuidSchema,
  tags: z.array(z.string().max(200)).max(100),
});

// --- period notes (the note of a week, a month or a quarter, 0043) -----------
// Shaped like a day's note: `write` is an upsert keyed by the period, carrying the
// client's row id, and never mints a second note for it. What is beside the text (its
// title, tags and lock) is set with `update`, on a note that exists; each is a field
// of its own under last-writer-wins, so a rename never rolls back an edit.
export const periodNoteWriteSchema = z
  .strictObject({
    id: uuidSchema,
    period: notePeriodSchema,
    starts_on: isoDateSchema,
    content: z.string().max(100_000),
  })
  .refine((p) => isPeriodStart(p.period, p.starts_on), { message: 'starts_on must be a Monday, the 1st of a month or the 1st of a quarter', path: ['starts_on'] });
export const periodNoteUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    title: titleSchema.optional(),
    tags: z.array(z.string().max(200)).max(100).optional(),
    locked: z.boolean().optional(),
  })
  .refine((p) => Object.keys(p).length > 1, { message: 'period_note.update requires at least one field' });
export const periodNoteDeleteSchema = idOnly;

// --- task steps (checklist on a task, W3/D4) --------------------------------
// A client-minted row id + the parent task + the fractional order (same scheme
// as nodes); the parent-is-a-task + not-done gate is an invariant, not a shape.
export const stepAddSchema = z.strictObject({
  id: uuidSchema,
  task_id: uuidSchema,
  title: titleSchema,
  sort_order: sortOrderSchema,
});
export const stepRenameSchema = z.strictObject({ id: uuidSchema, title: titleSchema });
export const stepToggleSchema = z.strictObject({ id: uuidSchema, done: z.boolean() });
export const stepReorderSchema = z.strictObject({ id: uuidSchema, sort_order: sortOrderSchema });
export const stepRemoveSchema = idOnly; // step row id

// --- agenda plans (another arrangement of a week or a day, 0033) -------------
// Saving a plan never touches the calendar: using one is a handful of ordinary
// block commands, plus `active_on` here to say which days follow it.
export const planCreateSchema = z.strictObject({
  id: uuidSchema,
  letter: planLetterSchema,
  name: planNameSchema,
  dates: planDatesSchema,
  active_on: planActiveSchema.optional(),
  slots: planSlotsSchema,
  sort_order: sortOrderSchema,
});
export const planUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    name: planNameSchema.optional(),
    dates: planDatesSchema.optional(),
    active_on: planActiveSchema.optional(),
    slots: planSlotsSchema.optional(),
    sort_order: sortOrderSchema.optional(),
  })
  .refine((p) => Object.keys(p).length > 1, { message: 'plan.update requires at least one field' });
export const planDeleteSchema = idOnly;

// --- automation & blocker rules ---------------------------------------------

export const ruleCreateSchema = z.strictObject({
  id: uuidSchema,
  trigger: z.enum(['task_completed', 'task_created']),
  conditions: boundedJsonSchema,
  actions: boundedJsonSchema,
  enabled: z.boolean().optional(),
});
export const ruleUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    trigger: z.enum(['task_completed', 'task_created']).optional(),
    conditions: boundedJsonSchema.optional(),
    actions: boundedJsonSchema.optional(),
  })
  .refine((p) => Object.keys(p).length > 1, 'rule.update needs at least one field');
export const ruleToggleSchema = z.strictObject({ id: uuidSchema, enabled: z.boolean() });
export const ruleDeleteSchema = idOnly;

export const blockerCreateSchema = z.strictObject({
  id: uuidSchema,
  scope: boundedJsonSchema,
  predicate: boundedJsonSchema,
  label: labelSchema,
  enabled: z.boolean().optional(),
});
export const blockerUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    scope: boundedJsonSchema.optional(),
    predicate: boundedJsonSchema.optional(),
    label: labelSchema.optional(),
  })
  .refine((p) => Object.keys(p).length > 1, 'blocker.update needs at least one field');
export const blockerToggleSchema = z.strictObject({ id: uuidSchema, enabled: z.boolean() });
export const blockerDeleteSchema = idOnly;

// --- diagram layout & groups ------------------------------------------------

export const layoutSetPositionSchema = z.strictObject({
  diagram_id: uuidSchema,
  node_id: uuidSchema,
  x: coordinateSchema,
  y: coordinateSchema,
  group_id: uuidSchema.nullable().optional(),
});
export const layoutSetCollapsedSchema = z.strictObject({
  diagram_id: uuidSchema,
  node_id: uuidSchema,
  collapsed: z.boolean(),
});
/**
 * Deterministic sort_order cleanup over `(sort_order, hlc)` (§7.10a). Carries
 * the sibling group (`parent_id`, null = roots) and its children in canonical
 * order; the server (or a batch job) reassigns clean, evenly-spaced fractions.
 * Idempotent and provenance-tagged (server-assigned). See merge/renormalize.ts.
 */
export const layoutRenormalizeOrderSchema = z.strictObject({
  parent_id: uuidSchema.nullable(),
  // SEC-3/F5: bounded — the dispatcher runs one ownership query AND one LWW
  // update per id, so an unbounded list is a per-request amplifier.
  node_ids: z.array(uuidSchema).min(1).max(MAX_RENORMALIZE_NODES),
});
export const groupCreateSchema = z.strictObject({
  id: uuidSchema,
  diagram_id: uuidSchema,
  label: labelSchema,
  color: labelSchema.nullable().optional(),
});
export const groupUpdateSchema = z
  .strictObject({
    id: uuidSchema,
    label: labelSchema.optional(),
    color: labelSchema.nullable().optional(),
  })
  .refine((p) => Object.keys(p).length > 1, 'group.update needs at least one field');
export const groupDeleteSchema = idOnly;

// --- review inbox (§7.13) ---------------------------------------------------
// Closing a durable conflict/rejection item. The item row is server-owned and
// synced down; the client CLOSES it through a command (not a row patch), so the
// only trusted write path still holds — the server flips `status`+`resolved_at`,
// re-applies authoritatively, and the canonical row reconciles the overlay away.
export const reviewResolveSchema = idOnly; // review item id
export const reviewDismissSchema = idOnly; // review item id

/**
 * The catalog: verb name → payload schema. The dispatcher rejects any name
 * not present here with E_UNKNOWN_COMMAND, and parses with the schema (E_PARSE).
 */
export const COMMAND_SCHEMAS = {
  'node.create': nodeCreateSchema,
  'node.rename': nodeRenameSchema,
  'node.set_description': nodeSetDescriptionSchema,
  'node.set_attributes': nodeSetAttributesSchema,
  'node.move': nodeMoveSchema,
  'node.retype': nodeRetypeSchema,
  'node.set_dates': nodeSetDatesSchema,
  'node.set_estimate': nodeSetEstimateSchema,
  'node.reorder': nodeReorderSchema,
  'node.check_off': nodeCheckOffSchema,
  'node.uncheck': nodeUncheckSchema,
  'node.soft_delete': nodeSoftDeleteSchema,
  'node.restore': nodeRestoreSchema,
  'activity.promote': activityPromoteSchema,
  'edge.create': edgeCreateSchema,
  'edge.delete': edgeDeleteSchema,
  'block.create': blockCreateSchema,
  'block.move': blockMoveSchema,
  'block.update': blockUpdateSchema,
  'block.set_anchor': blockSetAnchorSchema,
  'block.delete': blockDeleteSchema,
  'block.accept_suggestion': blockAcceptSuggestionSchema,
  'block.reject_suggestion': blockRejectSuggestionSchema,
  'timer.clock_in': timerClockInSchema,
  'timer.clock_out': timerClockOutSchema,
  'timer.review': timerReviewSchema,
  'timer.adjust': timerAdjustSchema,
  'timer.delete': timerDeleteSchema,
  'break.log': breakLogSchema,
  'timezone.change': timezoneChangePayloadSchema,
  'habit.create': habitCreateSchema,
  'habit.update': habitUpdateSchema,
  'habit.delete': habitDeleteSchema,
  'habit.check_off': habitCheckOffSchema,
  'habit.uncheck': habitUncheckSchema,
  'sprint.create': sprintCreateSchema,
  'sprint.add_node': sprintAddNodeSchema,
  'sprint.remove_node': sprintRemoveNodeSchema,
  'sprint.delete': sprintDeleteSchema,
  'board.create': boardCreateSchema,
  'board.update': boardUpdateSchema,
  'criterion.create': criterionCreateSchema,
  'criterion.rename': criterionRenameSchema,
  'criterion.delete': criterionDeleteSchema,
  'criterion.set_weight': criterionSetWeightSchema,
  'score.set': scoreSetSchema,
  'tag.create': tagCreateSchema,
  'tag.rename': tagRenameSchema,
  'tag.delete': tagDeleteSchema,
  'tag.place': tagPlaceSchema,
  'tag.unplace': tagUnplaceSchema,
  'tag.answer': tagAnswerPayloadSchema,
  'tag.clear_answer': tagClearAnswerSchema,
  'journal.write': journalWriteSchema,
  'journal.append': journalAppendSchema,
  'journal.delete': journalDeleteSchema,
  'journal.set_locked': journalSetLockedSchema,
  'journal.set_title': journalSetTitleSchema,
  'journal.set_tags': journalSetTagsSchema,
  'period_note.write': periodNoteWriteSchema,
  'period_note.update': periodNoteUpdateSchema,
  'period_note.delete': periodNoteDeleteSchema,
  'step.add': stepAddSchema,
  'step.rename': stepRenameSchema,
  'step.toggle': stepToggleSchema,
  'step.reorder': stepReorderSchema,
  'step.remove': stepRemoveSchema,
  'plan.create': planCreateSchema,
  'plan.update': planUpdateSchema,
  'plan.delete': planDeleteSchema,
  'rule.create': ruleCreateSchema,
  'rule.update': ruleUpdateSchema,
  'rule.toggle': ruleToggleSchema,
  'rule.delete': ruleDeleteSchema,
  'blocker.create': blockerCreateSchema,
  'blocker.update': blockerUpdateSchema,
  'blocker.toggle': blockerToggleSchema,
  'blocker.delete': blockerDeleteSchema,
  'layout.set_position': layoutSetPositionSchema,
  'layout.set_collapsed': layoutSetCollapsedSchema,
  'layout.renormalize_order': layoutRenormalizeOrderSchema,
  'group.create': groupCreateSchema,
  'group.update': groupUpdateSchema,
  'group.delete': groupDeleteSchema,
  'review.resolve': reviewResolveSchema,
  'review.dismiss': reviewDismissSchema,
  'settings.update': settingsUpdateSchema,
} as const;

export type CommandName = keyof typeof COMMAND_SCHEMAS;
export const COMMAND_NAMES = Object.keys(COMMAND_SCHEMAS) as CommandName[];

/** V-16: own names only. `in` would also find "toString" and "constructor", which are not schemas. */
export function isCommandName(name: string): name is CommandName {
  return Object.hasOwn(COMMAND_SCHEMAS, name);
}
