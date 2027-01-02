/**
 * Journal day log (Annex L) — the read-only "Day log" footer under each journal
 * day, DERIVED from facts the caller already holds. There is no `day_logs` table
 * and no writer anywhere in the system: this module is the whole feature, called
 * at client render (`useDayLog`) and at server export time (`runJournalExport`).
 *
 * Consequences that are load-bearing, not incidental:
 * - The log is a snapshot of CURRENT facts, never history. Unchecking a task
 *   removes its line; renaming updates the title; deleting erases it everywhere.
 * - Day assignment goes through `bucketDate` and nothing else (§7.2): a block
 *   belongs to the day of `starts_at` (one crossing the reset hour stays on its
 *   start day), a completion to the day of `completed_at`. Changing the timezone
 *   or day-reset hour therefore re-buckets EVERY day at the next render.
 * - PURE (§16): no wall clock, no IO. The output depends on `date`, never `now`.
 * - TOTAL over dirty rows: a malformed timestamp, an absent title, or an unknown
 *   timezone filters the row (or falls back) instead of throwing. The footer must
 *   never be able to break a journal page.
 */
import { z } from 'zod';

import {
  blockTaskIds,
  completionDispositionSchema,
  type BreakEntry,
  type CompletionDisposition,
  type Node,
  type ScheduleBlock,
  type TimeEntry,
  type TimezoneChange,
  timezoneChangeCauseSchema,
} from '../domain/entities';
import {
  isoDateTimeSchema,
  uuidSchema,
  type IsoDate,
  type IsoDateTime,
  type Uuid,
} from '../domain/primitives';
import {
  splitEffectiveMinutesByTask,
  summarizeSplitSpans,
  type SplitSpanFragment,
  type SplitSpanInput,
} from '../merge/split-focus';
import { DEFAULT_DAY_RESET_HOUR, DEFAULT_TIMEZONE } from '../status/context';
import { allDayDates } from '../time/all-day';
import { bucketDate, localParts } from '../time/bucket';
import { addDays, utcMsToIsoDate } from '../time/dates';
import { asEpochMillis, type EpochMillis } from '../time/instant';

/** Envelope version of the computed shape (bumped only on a breaking change). */
export const DAY_LOG_VERSION = 2;

/** Per-list cap: determinism over completeness (D2). Overflow becomes `truncated`. */
export const DAY_LOG_MAX_ENTRIES = 100;

/** JS `Date` is only defined within ±8.64e15 ms of the epoch; beyond that Intl throws. */
const MAX_EPOCH_MS = 8.64e15;

/** The project / vision a logged task rolls up to, by its nearest such ancestor. */
export const dayLogRefSchema = z.strictObject({ id: uuidSchema, title: z.string() });
export type DayLogRef = z.infer<typeof dayLogRefSchema>;

export const dayLogScheduledEntrySchema = z.strictObject({
  block_id: uuidSchema,
  task_id: uuidSchema.nullable(),
  title: z.string(),
  project: dayLogRefSchema.nullable(),
  vision: dayLogRefSchema.nullable(),
  starts_at: isoDateTimeSchema,
  ends_at: isoDateTimeSchema,
  /** The task is complete RIGHT NOW (any day) — not "completed inside this block". */
  done: z.boolean(),
  /** Present and true for blocked-off non-task timeblocks. */
  blocks_others: z.boolean().optional(),
  /** Present and true for an all-day item (filed by calendar date, no clock range). */
  all_day: z.boolean().optional(),
});
export type DayLogScheduledEntry = z.infer<typeof dayLogScheduledEntrySchema>;

export const dayLogCompletedEntrySchema = z.strictObject({
  task_id: uuidSchema,
  title: z.string(),
  project: dayLogRefSchema.nullable(),
  vision: dayLogRefSchema.nullable(),
  completed_at: isoDateTimeSchema,
  disposition: completionDispositionSchema,
  /** The task had a live committed block bucketed to this same day. */
  planned: z.boolean(),
});
export type DayLogCompletedEntry = z.infer<typeof dayLogCompletedEntrySchema>;

/** Time clocked in (a `time_entries` row), bucketed to the day it STARTED on. */
export const dayLogClockedEntrySchema = z.strictObject({
  entry_id: uuidSchema,
  task_id: uuidSchema,
  title: z.string(),
  project: dayLogRefSchema.nullable(),
  vision: dayLogRefSchema.nullable(),
  started_at: isoDateTimeSchema,
  /** null = the clock is still running, so there is no end and no duration yet. */
  ended_at: isoDateTimeSchema.nullable(),
  /** Whole counted minutes (split-credited × focus_factor, rounded); null while running. */
  minutes: z.number().int().nonnegative().nullable(),
  /** Present when focus_factor was set to a value other than 1.0 (0..1). */
  focus_factor: z.number().min(0).max(1).optional(),
  /** Present (true) when any portion of this session overlapped another task's session. */
  split: z.boolean().optional(),
  /** Present (true) when start or end was manually edited from its original recorded time. */
  edited: z.boolean().optional(),
  /** Original pre-edit start instant when edited. */
  original_started_at: isoDateTimeSchema.nullable().optional(),
  /** Original pre-edit end instant when edited. */
  original_ended_at: isoDateTimeSchema.nullable().optional(),
});
export type DayLogClockedEntry = z.infer<typeof dayLogClockedEntrySchema>;

/**
 * A break taken that day (a `breaks` row), bucketed to the day it STARTED on.
 * An event of the day, not work: it belongs to no project or vision, adds nothing
 * to `clocked_minutes`, and is hidden when the log is narrowed to one.
 */
export const dayLogBreakEntrySchema = z.strictObject({
  break_id: uuidSchema,
  started_at: isoDateTimeSchema,
  ended_at: isoDateTimeSchema,
  /** Whole minutes taken (rounded). */
  minutes: z.number().int().nonnegative(),
  /** The length picked when it started — so the log can say how far over it ran. */
  planned_minutes: z.number().int().positive(),
});
export type DayLogBreakEntry = z.infer<typeof dayLogBreakEntrySchema>;

/**
 * The account's timezone changed that day (a `timezone_changes` row), bucketed by
 * when it happened. A note BESIDE the day's logs, not an event of its own: it never
 * makes an otherwise empty day show a log, adds nothing to any total, and is hidden
 * when the log is narrowed to a project or vision.
 */
export const dayLogTimezoneChangeEntrySchema = z.strictObject({
  change_id: uuidSchema,
  changed_at: isoDateTimeSchema,
  from_timezone: z.string(),
  to_timezone: z.string(),
  cause: timezoneChangeCauseSchema,
});
export type DayLogTimezoneChangeEntry = z.infer<typeof dayLogTimezoneChangeEntrySchema>;

export const dayLogEntriesSchema = z.strictObject({
  v: z.literal(DAY_LOG_VERSION),
  scheduled: z.array(dayLogScheduledEntrySchema),
  clocked: z.array(dayLogClockedEntrySchema),
  /**
   * Time clocked in over the day: the UNION of the finished entries, so time two
   * overlapping timers share is counted once (a running one has no duration yet).
   */
  clocked_minutes: z.number().int().nonnegative(),
  completed: z.array(dayLogCompletedEntrySchema),
  /** Breaks taken that day, oldest first. Present only when the day has one. */
  breaks: z.array(dayLogBreakEntrySchema).optional(),
  /** Timezone changes that day, oldest first. Present only when the day has one (and a log). */
  timezone_changes: z.array(dayLogTimezoneChangeEntrySchema).optional(),
  /** Present only when a list overflowed the cap; counts the DROPPED rows. */
  truncated: z
    .strictObject({
      scheduled: z.number().int().nonnegative(),
      clocked: z.number().int().nonnegative(),
      completed: z.number().int().nonnegative(),
    })
    .optional(),
});
export type DayLogEntries = z.infer<typeof dayLogEntriesSchema>;

/** Day-assignment settings; each field falls back to the §6.0 DDL default. */
export interface DayLogSettings {
  dayResetHour?: number | null;
  timezone?: string | null;
}

/**
 * The fields the computation actually reads. Declared as the minimum so a caller
 * can pass full rows (the client's merged replica) OR a narrow projection (the
 * export's SELECT), without a widening cast in either direction.
 */
export type DayLogNode = Pick<
  Node,
  | 'id'
  | 'deleted_at'
  | 'title'
  | 'completed_at'
  | 'completion_disposition'
  | 'parent_id'
  | 'node_type'
>;
export type DayLogBlock = Pick<
  ScheduleBlock,
  'id' | 'task_id' | 'status' | 'starts_at' | 'ends_at' | 'superseded_at' | 'deleted_at'
> &
  Partial<Pick<ScheduleBlock, 'block_kind' | 'title' | 'blocks_others' | 'planned_minutes' | 'all_day' | 'focus_tasks'>>;

export type DayLogTimeEntry = Pick<
  TimeEntry,
  'id' | 'task_id' | 'started_at' | 'ended_at' | 'deleted_at'
> & {
  focus_factor?: number | null;
  original_started_at?: IsoDateTime | null;
  original_ended_at?: IsoDateTime | null;
  /** The stored `edited` flag (moved by hand, shown as `*`). */
  edited?: boolean | null;
};

export type DayLogBreak = Pick<BreakEntry, 'id' | 'started_at' | 'ended_at' | 'planned_minutes' | 'deleted_at'>;

export type DayLogTimezoneChange = Pick<TimezoneChange, 'id' | 'changed_at' | 'from_timezone' | 'to_timezone' | 'cause' | 'deleted_at'>;

/**
 * Fact rows. Callers may pass supersets — this module filters and buckets.
 * 
odes must include each logged task's ANCESTORS (not just the task), because
 * the project / vision a line rolls up to is found by walking up from it.
 */
export interface DayLogFacts {
  nodes: Iterable<DayLogNode>;
  blocks: Iterable<DayLogBlock>;
  /** Optional so a caller with no time facts still compiles; absent = nothing clocked. */
  timeEntries?: Iterable<DayLogTimeEntry>;
  /** Finished breaks; absent = none taken. */
  breaks?: Iterable<DayLogBreak>;
  /** Changes of the account's timezone; absent = none. */
  timezoneChanges?: Iterable<DayLogTimezoneChange>;
}

export interface DayLogInput extends DayLogFacts, DayLogSettings {
  date: IsoDate;
}

// --- day assignment ---------------------------------------------------------

interface ResolvedSettings {
  dayResetHour: number;
  timezone: string;
}

const zoneUsable = new Map<string, boolean>();
/** Zone names remembered (they come from rows, so there is no telling how many). */
const ZONES_CAP = 256;

/** An IANA zone the platform actually knows — an unknown one makes Intl throw. */
function isUsableTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0) return false;
  const cached = zoneUsable.get(tz);
  if (cached !== undefined) return cached;
  let ok = true;
  try {
    localParts(asEpochMillis(0), tz);
  } catch {
    ok = false;
  }
  if (zoneUsable.size >= ZONES_CAP) zoneUsable.clear();
  zoneUsable.set(tz, ok);
  return ok;
}

function resolveSettings(settings: DayLogSettings): ResolvedSettings {
  const hour = settings.dayResetHour;
  return {
    dayResetHour:
      typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23
        ? hour
        : DEFAULT_DAY_RESET_HOUR,
    timezone: isUsableTimeZone(settings.timezone) ? settings.timezone : DEFAULT_TIMEZONE,
  };
}

/** Epoch ms for a row timestamp, or null when the row is unusable (totality). */
function epochOf(ts: unknown): number | null {
  if (typeof ts === 'number') {
    return Number.isFinite(ts) && Math.abs(ts) <= MAX_EPOCH_MS ? ts : null;
  }
  if (typeof ts !== 'string' || ts.length === 0) return null;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) || Math.abs(ms) > MAX_EPOCH_MS ? null : ms;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function idOf(value: unknown): Uuid | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** A stretch of ISO dates, first and last included, wide enough to leave no doubt. */
interface DateWindow {
  readonly from: IsoDate;
  readonly to: IsoDate;
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The dates a timestamp can be WRITTEN with and still fall on a day from `first` to
 * `last`: its own offset and the user's zone move it by less than a day each, the
 * reset hour by less than another. Null when that cannot be told (a date nobody writes).
 */
function datesAround(first: IsoDate, last: IsoDate): DateWindow | null {
  if (!PLAIN_DATE.test(first) || !PLAIN_DATE.test(last)) return null;
  const window = { from: addDays(first, -3), to: addDays(last, 4) };
  return PLAIN_DATE.test(window.from) && PLAIN_DATE.test(window.to) ? window : null;
}

/**
 * True when `ts` is certainly outside `window`, told from its first ten characters:
 * a year of history is passed over without reading its timestamps. False for
 * anything not written YYYY-MM-DD…, which is then read properly.
 */
function isOutside(ts: unknown, window: DateWindow | null): boolean {
  return (
    window !== null &&
    typeof ts === 'string' &&
    DATED.test(ts) &&
    (ts < window.from || ts > window.to)
  );
}
const DATED = /^\d{4}-\d{2}-\d{2}/;

/** True when something that runs from `start` to `end` is certainly over before `window`, or begins after it. */
function endsBeforeOrStartsAfter(start: unknown, end: unknown, window: DateWindow | null): boolean {
  if (window === null) return false;
  return (isOutside(end, window) && (end as string) < window.from) || (isOutside(start, window) && (start as string) > window.to);
}

// --- the computation --------------------------------------------------------

interface Draft {
  scheduled: { ms: number; entry: DayLogScheduledEntry }[];
  clocked: { ms: number; entry: DayLogClockedEntry }[];
  /** Split-focus fragments for every finished entry bucketed to this day (pre-cap). */
  clockedFragments: SplitSpanFragment[];
  completed: { ms: number; entry: DayLogCompletedEntry }[];
  breaks: { ms: number; entry: DayLogBreakEntry }[];
  timezoneChanges: { ms: number; entry: DayLogTimezoneChangeEntry }[];
  /** Task ids holding a live committed block on this day — the `planned` marker. */
  plannedTaskIds: Set<Uuid>;
}

function draft(): Draft {
  return { scheduled: [], clocked: [], clockedFragments: [], completed: [], breaks: [], timezoneChanges: [], plannedTaskIds: new Set() };
}

/**
 * One pass over the facts, grouped by bucket date. `onlyDate` narrows to a single
 * day; passing null groups every day — so `computeDayLog` and
 * `computeDayLogsByDate` cannot drift (property-tested).
 */
function collect(
  facts: DayLogFacts,
  resolved: ResolvedSettings,
  onlyDate: IsoDate | null,
): Map<IsoDate, Draft> {
  const drafts = new Map<IsoDate, Draft>();
  const draftFor = (date: IsoDate): Draft => {
    const existing = drafts.get(date);
    if (existing) return existing;
    const created = draft();
    drafts.set(date, created);
    return created;
  };
  const bucketOf = (ms: number): IsoDate =>
    bucketDate(ms as EpochMillis, resolved.dayResetHour, resolved.timezone);
  const around = onlyDate === null ? null : datesAround(onlyDate, onlyDate);

  // Live nodes, indexed once: `nodes` may be a one-shot iterator, so it is walked
  // exactly once and the map is the input to the completed pass below.
  const liveNodes = new Map<Uuid, DayLogNode>();
  for (const node of facts.nodes) {
    if (!node || node.deleted_at !== null) continue;
    const id = idOf(node.id);
    if (id === null) continue;
    liveNodes.set(id, node);
  }

  // The project / vision a task rolls up to: its nearest such ancestor (or itself),
  // walked through LIVE nodes only and cycle-guarded, so a dirty parent chain can
  // only lose the attribution — never throw or loop. Memoised per task.
  const refCache = new Map<Uuid, { project: DayLogRef | null; vision: DayLogRef | null }>();
  const refsOf = (taskId: Uuid): { project: DayLogRef | null; vision: DayLogRef | null } => {
    const cached = refCache.get(taskId);
    if (cached) return cached;
    let project: DayLogRef | null = null;
    let vision: DayLogRef | null = null;
    const seen = new Set<Uuid>();
    let current = liveNodes.get(taskId);
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      if (project === null && current.node_type === 'project') {
        project = { id: current.id, title: textOf(current.title) };
      }
      if (vision === null && current.node_type === 'vision') {
        vision = { id: current.id, title: textOf(current.title) };
      }
      const parentId = idOf(current.parent_id);
      current = parentId === null ? undefined : liveNodes.get(parentId);
    }
    const found = { project, vision };
    refCache.set(taskId, found);
    return found;
  };

  // Pass 1 — live committed blocks, joined to their live node (or recorded as
  // non-task timeblocks / unified breaks).
  const seenBreakIds = new Set<Uuid>();
  for (const block of facts.blocks) {
    if (!block) continue;
    if (block.status !== 'committed' || block.superseded_at !== null || block.deleted_at !== null) {
      continue;
    }
    const blockId = idOf(block.id);
    if (blockId === null) continue;
    // (an all-day item runs over as many days as it likes: one begun long before may still be on)
    if (block.all_day === true ? endsBeforeOrStartsAfter(block.starts_at, block.ends_at, around) : isOutside(block.starts_at, around)) continue;
    const startsMs = epochOf(block.starts_at);
    const endsMs = epochOf(block.ends_at);
    if (startsMs === null || endsMs === null || endsMs < startsMs) continue;
    // an all-day item belongs to its calendar dates, every one it runs over: it
    // starts at midnight, which a reset hour would push back onto the day before
    const allDay = block.all_day === true;
    const dates = (
      allDay ? allDayDates(startsMs as EpochMillis, endsMs as EpochMillis, resolved.timezone) : [bucketOf(startsMs)]
    ).filter((d) => onlyDate === null || d === onlyDate);
    if (dates.length === 0) continue;

    const kind = block.block_kind ?? (block.task_id ? 'task' : 'timeblock');
    if (kind === 'break') {
      if (seenBreakIds.has(blockId)) continue;
      seenBreakIds.add(blockId);
      const planned =
        typeof block.planned_minutes === 'number' &&
        Number.isInteger(block.planned_minutes) &&
        block.planned_minutes > 0
          ? block.planned_minutes
          : Math.max(1, Math.round((endsMs - startsMs) / 60_000));
      draftFor(dates[0]!).breaks.push({
        ms: startsMs,
        entry: {
          break_id: blockId,
          started_at: block.starts_at,
          ended_at: block.ends_at,
          minutes: Math.round((endsMs - startsMs) / 60_000),
          planned_minutes: planned,
        },
      });
      continue;
    }

    if (kind === 'task') {
      const taskId = idOf(block.task_id);
      if (taskId === null) continue;
      const node = liveNodes.get(taskId);
      if (node === undefined) continue;
      for (const date of dates) {
        const target = draftFor(date);
        target.plannedTaskIds.add(taskId);
        target.scheduled.push({
          ms: startsMs,
          entry: {
            block_id: blockId,
            task_id: taskId,
            title: textOf(node.title),
            ...refsOf(taskId),
            starts_at: block.starts_at,
            ends_at: block.ends_at,
            done: node.completed_at !== null,
            ...(allDay ? { all_day: true } : {}),
          },
        });
      }
      continue;
    }

    const customTitle =
      typeof block.title === 'string' && block.title.trim().length > 0 ? block.title.trim() : 'Timeblock';
    for (const date of dates) {
      // a task pooled in focus time was planned for the day, as one with a block of its own is
      for (const taskId of blockTaskIds({ task_id: null, block_kind: kind, focus_tasks: block.focus_tasks })) draftFor(date).plannedTaskIds.add(taskId);
      draftFor(date).scheduled.push({
        ms: startsMs,
        entry: {
          block_id: blockId,
          task_id: null,
          title: customTitle,
          project: null,
          vision: null,
          starts_at: block.starts_at,
          ends_at: block.ends_at,
          done: false,
          ...(block.blocks_others ? { blocks_others: true } : {}),
          ...(allDay ? { all_day: true } : {}),
        },
      });
    }
  }

  // Pass 1b — clocked time, bucketed to the day the clock STARTED (a session that
  // crosses the reset hour stays on its start day, like a block). Soft-deleted
  // rows and rows pointing at a gone task are skipped; a missing or backwards end
  // reads as still running rather than as a negative duration.
  //
  // Split-focus shares are computed across ALL valid closed entries (not filtered
  // to `onlyDate` first), so an entry that crosses a day boundary and overlaps a
  // next-day session splits identically in `computeDayLog` and `computeDayLogsByDate`.
  // For one day that takes only the entries that overlap one of its own: they are
  // found in a second pass (`spansAround`), and the rest of the history is passed over.
  interface ClockedCandidate {
    date: IsoDate;
    entryId: Uuid;
    taskId: Uuid;
    node: DayLogNode;
    startedAt: IsoDateTime;
    endedAt: IsoDateTime | null;
    startMs: number;
    closed: boolean;
    focusFactor: number | null;
    edited: boolean;
    originalStartedAt: IsoDateTime | null;
    originalEndedAt: IsoDateTime | null;
  }
  // (walked twice for one day, so a one-shot iterator is read into a list first)
  const timeEntries: readonly DayLogTimeEntry[] = Array.isArray(facts.timeEntries) ? facts.timeEntries : [...(facts.timeEntries ?? [])];
  const closedSpans: SplitSpanInput[] = [];
  const clockedCandidates: ClockedCandidate[] = [];
  const dateOfClosedEntry = new Map<Uuid, IsoDate>();
  // from the first start to the last end among the finished entries of `onlyDate`
  let firstStart = Infinity;
  let lastEnd = -Infinity;
  for (const entry of timeEntries) {
    if (!entry || entry.deleted_at !== null) continue;
    if (isOutside(entry.started_at, around)) continue;
    const entryId = idOf(entry.id);
    const taskId = idOf(entry.task_id);
    if (entryId === null || taskId === null) continue;
    const startMs = epochOf(entry.started_at);
    if (startMs === null) continue;
    const node = liveNodes.get(taskId);
    if (node === undefined) continue;
    const endMs = entry.ended_at === null ? null : epochOf(entry.ended_at);
    // an end ON the start is a session trimmed to nothing (0 minutes), not a running one
    const closed = endMs !== null && endMs >= startMs;
    const focusFactor = focusOf(entry);
    if (closed && around === null) {
      closedSpans.push({ id: entryId, task_id: taskId, startMs, endMs, focus_factor: focusFactor });
    }
    const date = bucketOf(startMs);
    if (onlyDate !== null && date !== onlyDate) continue;
    if (closed) {
      dateOfClosedEntry.set(entryId, date);
      if (startMs < firstStart) firstStart = startMs;
      if (endMs > lastEnd) lastEnd = endMs;
    }
    const origStartMs = entry.original_started_at == null ? null : epochOf(entry.original_started_at);
    const origEndMs = entry.original_ended_at == null ? null : epochOf(entry.original_ended_at);
    const origStart = origStartMs !== null && origStartMs !== startMs ? entry.original_started_at! : null;
    const origEnd = origEndMs !== null && (endMs === null || origEndMs !== endMs) ? entry.original_ended_at! : null;
    // the stored flag decides the `*`; the originals only feed "Restore original"
    const edited = entry.edited === true;
    clockedCandidates.push({
      date,
      entryId,
      taskId,
      node,
      startedAt: entry.started_at,
      endedAt: closed ? entry.ended_at : null,
      startMs,
      closed,
      focusFactor,
      edited,
      originalStartedAt: origStart,
      originalEndedAt: origEnd,
    });
  }
  let followed = false;
  if (around !== null && dateOfClosedEntry.size > 0) {
    // rows that share an id (corrupt: ids are keys) are counted as one entry, wherever they are
    const rows = timeEntries.reduce((n, e) => (e && dateOfClosedEntry.has(e.id) ? n + 1 : n), 0);
    if (rows > clockedCandidates.reduce((n, c) => (c.closed ? n + 1 : n), 0)) {
      firstStart = -Infinity;
      lastEnd = Infinity;
    }
    if (lastEnd > firstStart) followed = spansAround(timeEntries, (id) => liveNodes.has(id), firstStart, lastEnd, closedSpans);
  }
  const split = summarizeSplitSpans(closedSpans, followed);
  for (const frag of split.fragments) {
    const date = dateOfClosedEntry.get(frag.id);
    if (date !== undefined) draftFor(date).clockedFragments.push(frag);
  }
  for (const c of clockedCandidates) {
    const stat = c.closed ? split.byEntry.get(c.entryId) : undefined;
    const minutes = c.closed ? Math.round(stat?.effectiveMinutes ?? 0) : null;
    const clockedEntry: DayLogClockedEntry = {
      entry_id: c.entryId,
      task_id: c.taskId,
      title: textOf(c.node.title),
      ...refsOf(c.taskId),
      started_at: c.startedAt,
      ended_at: c.endedAt,
      minutes,
      ...(c.focusFactor !== null && c.focusFactor !== 1 ? { focus_factor: c.focusFactor } : {}),
      ...(stat?.split ? { split: true } : {}),
      ...(c.edited ? { edited: true, original_started_at: c.originalStartedAt, original_ended_at: c.originalEndedAt } : {}),
    };
    draftFor(c.date).clocked.push({ ms: c.startMs, entry: clockedEntry });
  }

  // Pass 1c — breaks, bucketed to the day they STARTED on (like clocked time). A
  // row with an unusable or backwards span is skipped: a break always has an end.
  for (const b of facts.breaks ?? []) {
    if (!b || b.deleted_at !== null) continue;
    const breakId = idOf(b.id);
    if (breakId === null || seenBreakIds.has(breakId)) continue;
    seenBreakIds.add(breakId);
    const startMs = epochOf(b.started_at);
    const endMs = epochOf(b.ended_at);
    if (startMs === null || endMs === null || endMs < startMs) continue;
    const date = bucketOf(startMs);
    if (onlyDate !== null && date !== onlyDate) continue;
    const planned = typeof b.planned_minutes === 'number' && Number.isInteger(b.planned_minutes) && b.planned_minutes > 0 ? b.planned_minutes : 1;
    draftFor(date).breaks.push({
      ms: startMs,
      entry: { break_id: breakId, started_at: b.started_at, ended_at: b.ended_at, minutes: Math.round((endMs - startMs) / 60_000), planned_minutes: planned },
    });
  }

  // Pass 1d — timezone changes, bucketed by when they happened (in the zone the
  // account is in NOW, like everything else here).
  for (const c of facts.timezoneChanges ?? []) {
    if (!c || c.deleted_at !== null) continue;
    const changeId = idOf(c.id);
    if (changeId === null) continue;
    const ms = epochOf(c.changed_at);
    if (ms === null) continue;
    const date = bucketOf(ms);
    if (onlyDate !== null && date !== onlyDate) continue;
    draftFor(date).timezoneChanges.push({
      ms,
      entry: { change_id: changeId, changed_at: c.changed_at, from_timezone: textOf(c.from_timezone), to_timezone: textOf(c.to_timezone), cause: c.cause === 'manual' ? 'manual' : 'device' },
    });
  }

  // Pass 2 — completions. Runs after every block is bucketed so `planned` reads a
  // fully-populated set.
  for (const [taskId, node] of liveNodes) {
    if (node.completed_at === null || isOutside(node.completed_at, around)) continue;
    const completedMs = epochOf(node.completed_at);
    if (completedMs === null) continue;
    const date = bucketOf(completedMs);
    if (onlyDate !== null && date !== onlyDate) continue;
    const target = draftFor(date);
    target.completed.push({
      ms: completedMs,
      entry: {
        task_id: taskId,
        title: textOf(node.title),
        ...refsOf(taskId),
        completed_at: node.completed_at,
        disposition: dispositionOf(node.completion_disposition),
        planned: target.plannedTaskIds.has(taskId),
      },
    });
  }

  return drafts;
}

/** An entry's focus factor when it is one (0..1), else null. */
function focusOf(entry: DayLogTimeEntry): number | null {
  const raw = entry.focus_factor;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : null;
}

/**
 * Every finished entry of a live task that overlaps [fromMs, toMs), added to `out`
 * in the order given. Returns whether any finished entry ends after `toMs`:
 * `splitSpans` needs to know that these are not the last of the whole list.
 */
function spansAround(
  entries: readonly DayLogTimeEntry[],
  isLive: (taskId: Uuid) => boolean,
  fromMs: number,
  toMs: number,
  out: SplitSpanInput[],
): boolean {
  const around = Number.isFinite(toMs - fromMs) ? datesAround(utcMsToIsoDate(fromMs), utcMsToIsoDate(toMs)) : null;
  let later = false;
  for (const entry of entries) {
    if (!entry || entry.deleted_at !== null || entry.ended_at === null) continue;
    if (around !== null) {
      // over before the stretch begins, told from the date it ended
      if (isOutside(entry.ended_at, around) && entry.ended_at < around.from) continue;
      // begun after it is over: once one of those is known, the others tell nothing new
      if (later && isOutside(entry.started_at, around) && entry.started_at > around.to) continue;
    }
    const id = idOf(entry.id);
    const taskId = idOf(entry.task_id);
    if (id === null || taskId === null || !isLive(taskId)) continue;
    const startMs = epochOf(entry.started_at);
    const endMs = epochOf(entry.ended_at);
    if (startMs === null || endMs === null || endMs <= startMs) continue;
    if (startMs < toMs && endMs > fromMs) {
      out.push({ id, task_id: taskId, startMs, endMs, focus_factor: focusOf(entry) });
    }
    if (endMs > toMs) later = true;
  }
  return later;
}

function dispositionOf(value: unknown): CompletionDisposition {
  return value === 'obsolete' ? 'obsolete' : 'completed';
}

/**
 * Total counted minutes (split-credited × focus_factor) across a set of
 * fragments: each task's fragments are unioned (so offline double clock-ins on
 * the same task count once), then summed across tasks and rounded once at the end.
 */
function sumSplitFragmentsMinutes(fragments: readonly SplitSpanFragment[]): number {
  let total = 0;
  for (const mins of splitEffectiveMinutesByTask(fragments).values()) total += mins;
  return Math.round(total);
}

/**
 * Total counted minutes for a filtered subset of a day's clocked lines.
 * Splits against ALL finished lines in the unfiltered day (so overlapping tasks
 * outside the filter still take their share), applies each entry's focus_factor,
 * and preserves any cross-day or post-cap split already reflected in `minutes`.
 */
function filteredClockedMinutes(
  allClocked: readonly DayLogClockedEntry[],
  matchingIds: ReadonlySet<Uuid>,
): number {
  const spans: SplitSpanInput[] = [];
  const entryById = new Map<Uuid, DayLogClockedEntry>();
  for (const e of allClocked) {
    if (e.ended_at === null) continue;
    const startMs = epochOf(e.started_at);
    const endMs = epochOf(e.ended_at);
    if (startMs !== null && endMs !== null && endMs > startMs) {
      spans.push({ id: e.entry_id, task_id: e.task_id, startMs, endMs, focus_factor: e.focus_factor ?? 1.0 });
      entryById.set(e.entry_id, e);
    }
  }
  const { fragments, byEntry } = summarizeSplitSpans(spans);
  const scaleByEntry = new Map<Uuid, number>();
  for (const [id, e] of entryById) {
    if (!e.split || e.minutes === null) continue;
    const sameDay = byEntry.get(id)?.effectiveMinutes ?? 0;
    if (sameDay > 0 && sameDay - e.minutes > 0.5) {
      scaleByEntry.set(id, e.minutes / sameDay);
    }
  }
  const kept: SplitSpanFragment[] = [];
  for (const f of fragments) {
    if (!matchingIds.has(f.id)) continue;
    const scale = scaleByEntry.get(f.id);
    kept.push(scale === undefined ? f : { ...f, share: f.share * scale });
  }
  return sumSplitFragmentsMinutes(kept);
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic order + cap. Returns null for an empty day (D1: null = no footer) —
 * timezone changes alone do not make a day non-empty: they annotate its logs.
 */
function finalize(source: Draft): DayLogEntries | null {
  if (source.scheduled.length === 0 && source.clocked.length === 0 && source.completed.length === 0 && source.breaks.length === 0) {
    return null;
  }
  const scheduled = [...source.scheduled]
    .sort((a, b) => a.ms - b.ms || compareIds(a.entry.block_id, b.entry.block_id))
    .map((s) => s.entry);
  const clocked = [...source.clocked]
    .sort((a, b) => a.ms - b.ms || compareIds(a.entry.entry_id, b.entry.entry_id))
    .map((c) => c.entry);
  const completed = [...source.completed]
    .sort((a, b) => a.ms - b.ms || compareIds(a.entry.task_id, b.entry.task_id))
    .map((c) => c.entry);
  const droppedScheduled = Math.max(0, scheduled.length - DAY_LOG_MAX_ENTRIES);
  const droppedClocked = Math.max(0, clocked.length - DAY_LOG_MAX_ENTRIES);
  const droppedCompleted = Math.max(0, completed.length - DAY_LOG_MAX_ENTRIES);
  const entries: DayLogEntries = {
    v: DAY_LOG_VERSION,
    scheduled: scheduled.slice(0, DAY_LOG_MAX_ENTRIES),
    clocked: clocked.slice(0, DAY_LOG_MAX_ENTRIES),
    // the TOTAL over every entry (pre-cap), split-credited so overlapping time is never double-counted
    clocked_minutes: sumSplitFragmentsMinutes(source.clockedFragments),
    completed: completed.slice(0, DAY_LOG_MAX_ENTRIES),
  };
  if (source.breaks.length > 0) {
    entries.breaks = [...source.breaks]
      .sort((a, b) => a.ms - b.ms || compareIds(a.entry.break_id, b.entry.break_id))
      .map((b) => b.entry)
      .slice(0, DAY_LOG_MAX_ENTRIES);
  }
  if (source.timezoneChanges.length > 0) {
    entries.timezone_changes = [...source.timezoneChanges]
      .sort((a, b) => a.ms - b.ms || compareIds(a.entry.change_id, b.entry.change_id))
      .map((c) => c.entry)
      .slice(0, DAY_LOG_MAX_ENTRIES);
  }
  if (droppedScheduled > 0 || droppedClocked > 0 || droppedCompleted > 0) {
    entries.truncated = {
      scheduled: droppedScheduled,
      clocked: droppedClocked,
      completed: droppedCompleted,
    };
  }
  return entries;
}

/** The day log for ONE day, or null when the day holds nothing to log. */
export function computeDayLog(input: DayLogInput): DayLogEntries | null {
  const resolved = resolveSettings(input);
  const drafts = collect(input, resolved, input.date);
  const found = drafts.get(input.date);
  return found ? finalize(found) : null;
}

/**
 * Every non-empty day in one pass — what the export uses, so a full archive costs
 * one traversal instead of one per day.
 */
export function computeDayLogsByDate(
  facts: DayLogFacts,
  settings: DayLogSettings = {},
): Map<IsoDate, DayLogEntries> {
  const resolved = resolveSettings(settings);
  const out = new Map<IsoDate, DayLogEntries>();
  for (const [date, source] of collect(facts, resolved, null)) {
    const entries = finalize(source);
    if (entries !== null) out.set(date, entries);
  }
  return out;
}

/** True when the log has no lines at all (what `computeDayLog` reports as null). */
export function isDayLogEmpty(entries: DayLogEntries | null | undefined): boolean {
  return (
    !entries ||
    (entries.scheduled.length === 0 &&
      entries.clocked.length === 0 &&
      entries.completed.length === 0 &&
      (entries.breaks?.length ?? 0) === 0)
  );
}

// --- filtering --------------------------------------------------------------

/** Which project / vision a view is narrowed to; null = no narrowing on that axis. */
export interface DayLogFilter {
  project_id: Uuid | null;
  vision_id: Uuid | null;
}

export const NO_DAY_LOG_FILTER: DayLogFilter = { project_id: null, vision_id: null };

export function isDayLogFilterActive(filter: DayLogFilter): boolean {
  return filter.project_id !== null || filter.vision_id !== null;
}

interface Attributed {
  project: DayLogRef | null;
  vision: DayLogRef | null;
}

function matchesFilter(entry: Attributed, filter: DayLogFilter): boolean {
  if (filter.project_id !== null && entry.project?.id !== filter.project_id) return false;
  if (filter.vision_id !== null && entry.vision?.id !== filter.vision_id) return false;
  return true;
}

/**
 * The day log narrowed to one project and/or vision (both set = BOTH must match),
 * or null when nothing on the day belongs to it. A view over the computed log —
 * the stored/exported log is never filtered. 	runcated is dropped: it counted
 * rows hidden by the cap of the UNFILTERED list, which says nothing about this one.
 * Breaks and timezone changes are dropped too: they belong to no project or vision.
 */
export function filterDayLog(
  entries: DayLogEntries | null | undefined,
  filter: DayLogFilter,
): DayLogEntries | null {
  if (!entries) return null;
  if (!isDayLogFilterActive(filter)) return entries;
  const clocked = entries.clocked.filter((e) => matchesFilter(e, filter));
  const matchingIds = new Set(clocked.map((e) => e.entry_id));
  const out: DayLogEntries = {
    v: DAY_LOG_VERSION,
    scheduled: entries.scheduled.filter((e) => matchesFilter(e, filter)),
    clocked,
    clocked_minutes: filteredClockedMinutes(entries.clocked, matchingIds),
    completed: entries.completed.filter((e) => matchesFilter(e, filter)),
  };
  return isDayLogEmpty(out) ? null : out;
}

/** Distinct projects and visions a day log mentions, A–Z — the filter's options. */
export function dayLogRefs(
  entries: DayLogEntries | null | undefined,
): { projects: DayLogRef[]; visions: DayLogRef[] } {
  const projects = new Map<Uuid, DayLogRef>();
  const visions = new Map<Uuid, DayLogRef>();
  if (entries) {
    for (const list of [entries.scheduled, entries.clocked, entries.completed] as Attributed[][]) {
      for (const e of list) {
        if (e.project) projects.set(e.project.id, e.project);
        if (e.vision) visions.set(e.vision.id, e.vision);
      }
    }
  }
  const byTitle = (a: DayLogRef, b: DayLogRef) =>
    a.title.localeCompare(b.title) || compareIds(a.id, b.id);
  return { projects: [...projects.values()].sort(byTitle), visions: [...visions.values()].sort(byTitle) };
}

// --- rendering --------------------------------------------------------------

export interface DayLogRenderOptions {
  timezone?: string | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * `HH:mm` in the user's zone, via the same cached Intl.DateTimeFormat that
 * `bucketDate` uses — nothing from the Intl surface Hermes lacks, which the
 * mobile hermes-compat guard greps for. Unusable timestamps render `--:--`.
 */
export function formatDayLogTime(
  ts: EpochMillis | IsoDateTime,
  timezone?: string | null,
): string {
  const ms = epochOf(ts);
  if (ms === null) return '--:--';
  const zone = isUsableTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const { hour, minute } = localParts(ms as EpochMillis, zone);
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** Titles are user prose: flatten newlines so one can't break out of the list. */
function inlineTitle(title: string): string {
  const flat = title.replace(/\s+/g, ' ').trim();
  return flat.length > 0 ? flat : '(untitled)';
}

/** 45m, 1h 30m, 2h — whole minutes, never a decimal-hours figure. */
export function formatDayLogDuration(minutes: number): string {
  const total = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** One completed line, without its bullet: the time, the title and its marks. */
export function renderCompletedLine(c: DayLogCompletedEntry, timezone?: string | null): string {
  const marks = [c.planned ? '' : ' (unplanned)', c.disposition === 'obsolete' ? ' (descoped)' : ''];
  return `${formatDayLogTime(c.completed_at, timezone)} ${inlineTitle(c.title)}${marks.join('')}`;
}

export const DAY_LOG_HEADING = '### Day log';
/** The deterministic boundary a future importer could strip on (D7). */
export const DAY_LOG_SEPARATOR = '\n\n---\n\n';

/**
 * The markdown form of a day log — the ONLY textual rendering, shared by the day
 * `.md` download, the archive zip, and mobile Share, so the surfaces cannot drift.
 */
export function renderDayLogMarkdown(
  entries: DayLogEntries,
  options: DayLogRenderOptions = {},
): string {
  const tz = options.timezone;
  const lines: string[] = [DAY_LOG_HEADING];
  const dropped = entries.truncated;
  if (entries.scheduled.length > 0) {
    lines.push('', '**Scheduled**', '');
    for (const s of entries.scheduled) {
      const range = s.all_day ? 'All day' : `${formatDayLogTime(s.starts_at, tz)}–${formatDayLogTime(s.ends_at, tz)}`;
      if (s.task_id === null) {
        const suffix = s.blocks_others ? ' (blocked)' : '';
        lines.push(`- ${range} ${inlineTitle(s.title)}${suffix}`);
      } else {
        lines.push(`- [${s.done ? 'x' : ' '}] ${range} ${inlineTitle(s.title)}`);
      }
    }
    if (dropped && dropped.scheduled > 0) lines.push(`- +${dropped.scheduled} more`);
  }
  if (entries.clocked.length > 0) {
    lines.push('', `**Clocked** — ${formatDayLogDuration(entries.clocked_minutes)}`, '');
    for (const k of entries.clocked) {
      const from = formatDayLogTime(k.started_at, tz);
      const editedMark = k.edited ? '*' : '';
      const span =
        k.ended_at === null
          ? `${from}–${editedMark} (running)`
          : `${from}–${formatDayLogTime(k.ended_at, tz)}${editedMark} (${formatDayLogDuration(k.minutes ?? 0)}${k.split ? ', split' : ''})`;
      lines.push(`- ${span} ${inlineTitle(k.title)}`);
    }
    if (dropped && dropped.clocked > 0) lines.push(`- +${dropped.clocked} more`);
  }
  const breaks = entries.breaks ?? [];
  if (breaks.length > 0) {
    const total = breaks.reduce((sum, b) => sum + b.minutes, 0);
    lines.push('', `**Breaks** — ${formatDayLogDuration(total)}`, '');
    for (const b of breaks) {
      const over = b.minutes - b.planned_minutes;
      const overText = over >= 1 ? ` · ${formatDayLogDuration(over)} over the ${formatDayLogDuration(b.planned_minutes)} planned` : '';
      lines.push(`- ${formatDayLogTime(b.started_at, tz)}–${formatDayLogTime(b.ended_at, tz)} (${formatDayLogDuration(b.minutes)}) Break${overText}`);
    }
  }
  const zones = entries.timezone_changes ?? [];
  if (zones.length > 0) {
    lines.push('', '**Timezone changes**', '');
    for (const c of zones) {
      const by = c.cause === 'manual' ? 'set by hand' : 'device moved';
      lines.push(`- ${formatDayLogTime(c.changed_at, tz)} ${inlineTitle(c.from_timezone)} → ${inlineTitle(c.to_timezone)} (${by})`);
    }
  }
  if (entries.completed.length > 0) {
    lines.push('', '**Completed**', '');
    for (const c of entries.completed) lines.push(`- ${renderCompletedLine(c, tz)}`);
    if (dropped && dropped.completed > 0) lines.push(`- +${dropped.completed} more`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * A day's export bytes: the note `content` VERBATIM, then the day-log section.
 * `content` is always a prefix of the result — the journal `.md` contract (D7)
 * survives the append, and an empty note yields the section alone (a log-only day).
 */
export function composeDayMarkdown(
  content: string,
  entries: DayLogEntries | null | undefined,
  options: DayLogRenderOptions = {},
): string {
  const body = typeof content === 'string' ? content : '';
  if (isDayLogEmpty(entries)) return body;
  const section = renderDayLogMarkdown(entries as DayLogEntries, options);
  return body.length === 0 ? section : `${body}${DAY_LOG_SEPARATOR}${section}`;
}
