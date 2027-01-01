/**
 * Split focus (I5, up to MAX_OPEN_TIMERS running at once): while timers on N
 * different tasks overlap, each task is credited 1/N of that time. PURE (§16).
 *
 * The split is DERIVED at read time from the entries' own start/stop times — no
 * stored weight and no reliance on `focus_factor` (which is a separate multiple
 * applied afterward where effective time is wanted) — so history never needs
 * rewriting and an offline device that learns about an overlapping entry later
 * converges to the same numbers.
 *
 * Only the portion of a session that actually overlaps other tasks is split;
 * any solo portion keeps share 1.0. Because the sweep runs over every start/end
 * boundary symmetrically, tasks can clock on or off mid-session and the total
 * credited across all tasks never exceeds the wall-clock time that passed.
 *
 * `splitConcurrent` cuts every live entry at each moment the set of running
 * TASKS changes and tags each fragment with its `share` (1/N). Two entries on
 * the SAME task (an offline double clock-in) are one task, not two — their
 * overlap is still unioned once by `mergeTimeEntries`, which weights each
 * instant by the fragment's share. Fragments keep their entry's id and task_id.
 *
 * Aggregates call this on the user's FULL entry list and only then pick a task's
 * fragments: a task's share depends on what else was running.
 */
import type { TimeEntry } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import { asEpochMillis, epochMillisToIso as toIso, isoToEpochMillis, type EpochMillis } from '../time/instant';
import { coveredMs } from './covered';

const epochMillisToIso = (ms: number) => toIso(asEpochMillis(ms));
const MS_PER_MIN = 60_000;

export type SplitEntry = TimeEntry & { readonly share: number };

/** Minimal interval input for split-focus calculation (focus_factor is carried through, never used to compute shares). */
export interface SplitSpanInput {
  readonly id: string;
  readonly task_id: string;
  readonly startMs: number;
  readonly endMs: number;
  /** Separate multiplier for counted/effective time (default 1.0); does NOT affect split shares. */
  readonly focus_factor?: number | null;
}

/** A constant-share fragment produced by splitting concurrent spans. */
export interface SplitSpanFragment {
  readonly id: string;
  readonly task_id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly share: number;
  /** Separate focus multiple carried from the parent span (default 1.0). */
  readonly focus: number;
}

/** Per-entry result of split-focus calculation. */
export interface SplitEntrySummary {
  /** Split-credited minutes BEFORE focus_factor (overlapping portions divided by concurrent task count). */
  readonly minutes: number;
  /** Counted minutes AFTER applying focus_factor (`minutes * (focus_factor ?? 1.0)`). */
  readonly effectiveMinutes: number;
  /** Unsplit wall-clock duration of the entry in minutes. */
  readonly wallMinutes: number;
  /** True iff at least one portion of the entry overlapped another task (share < 1). */
  readonly split: boolean;
}

/**
 * One piece of an entry, during which the number of tasks running with it did not
 * change: `SplitEntry` in epoch ms and without a copy of the entry. What every
 * total in this package is added up from.
 */
export interface EntrySpan {
  readonly entry: TimeEntry;
  /** When the ENTRY started (its pieces all belong to the day it did). */
  readonly entryStartMs: number;
  readonly startMs: number;
  readonly endMs: number;
  /** 1/N while N tasks' timers overlapped; 1 alone. */
  readonly share: number;
}

// --- the sweep ----------------------------------------------------------------

/** A span being cut: what it is, when it runs, and the piece of it now growing. */
interface Cut<T> {
  readonly of: T;
  readonly task: string;
  readonly startMs: number;
  readonly endMs: number;
  /** Its place in the list it came from: spans that start together stay in that order. */
  readonly at: number;
  pieceStart: number;
  pieceEnd: number;
  /** The share of the growing piece; 0 while there is none. */
  pieceShare: number;
}

type Emit<T> = (cut: Cut<T>, startMs: number, endMs: number, share: number) => void;

const newCut = <T>(of: T, task: string, startMs: number, endMs: number, at: number): Cut<T> => ({
  of, task, startMs, endMs, at, pieceStart: 0, pieceEnd: 0, pieceShare: 0,
});

const byStart = (a: Cut<unknown>, b: Cut<unknown>): number => a.startMs - b.startMs || a.at - b.at;

/** Past this many timers at once, tell the tasks apart with a Set (at most five really run). */
const FEW = 12;

function distinctTasks(running: readonly Cut<unknown>[]): number {
  if (running.length > FEW) return new Set(running.map((c) => c.task)).size;
  let count = 0;
  for (let i = 0; i < running.length; i += 1) {
    const { task } = running[i]!;
    let seen = false;
    for (let j = 0; j < i && !seen; j += 1) seen = running[j]!.task === task;
    if (!seen) count += 1;
  }
  return count;
}

/** The end (exclusive) of the run of spans that overlap one another, starting at `from`. */
function runFrom(cuts: readonly Cut<unknown>[], from: number): number {
  let runEnd = cuts[from]!.endMs;
  let to = from + 1;
  while (to < cuts.length && cuts[to]!.startMs < runEnd) {
    runEnd = Math.max(runEnd, cuts[to]!.endMs);
    to += 1;
  }
  return to;
}

/**
 * Cut one run (`cuts[from…to)`, sorted by start) at every boundary where the set of
 * concurrent distinct tasks changes, each piece with `share = 1 / N`; neighbouring
 * pieces of a span that keep the same share are one piece.
 *
 * Totals are added up in the order the pieces come out, so that order is part of
 * the result: a piece comes out when it ends; of those ending at one moment, the
 * later-started first — but at the very last moment of all (`last`: nothing in the
 * list runs on after this run) the earlier-started first.
 */
function cutRun<T>(cuts: readonly Cut<T>[], from: number, to: number, last: boolean, emit: Emit<T>): void {
  if (to === from + 1) {
    // alone from start to end: nearly every session there is
    const only = cuts[from]!;
    emit(only, only.startMs, only.endMs, 1);
    return;
  }
  const bounds: number[] = [];
  for (let i = from; i < to; i += 1) bounds.push(cuts[i]!.startMs, cuts[i]!.endMs);
  bounds.sort((a, b) => a - b);
  const running: Cut<T>[] = [];
  let next = from;
  const end = (at: number) => {
    for (let i = running.length - 1; i >= 0; i -= 1) {
      const cut = running[i]!;
      if (cut.endMs > at) continue;
      emit(cut, cut.pieceStart, cut.pieceEnd, cut.pieceShare);
      running.splice(i, 1);
    }
  };
  for (let b = 0; b + 1 < bounds.length; b += 1) {
    const lo = bounds[b]!;
    const hi = bounds[b + 1]!;
    if (hi === lo) continue;
    while (next < to && cuts[next]!.startMs <= lo) {
      const cut = cuts[next++]!;
      cut.pieceShare = 0; // a cut is swept again when a timer still runs (`splitEntrySpans`)
      running.push(cut);
    }
    end(lo);
    const share = 1 / distinctTasks(running);
    for (const cut of running) {
      if (cut.pieceShare === share) {
        cut.pieceEnd = hi;
        continue;
      }
      if (cut.pieceShare !== 0) emit(cut, cut.pieceStart, cut.pieceEnd, cut.pieceShare);
      cut.pieceStart = lo;
      cut.pieceEnd = hi;
      cut.pieceShare = share;
    }
  }
  if (last) for (const cut of running) emit(cut, cut.pieceStart, cut.pieceEnd, cut.pieceShare);
  else end(Infinity);
}

/** `cutRun` for every run from `from` on. */
function cutAll<T>(cuts: readonly Cut<T>[], from: number, nothingAfter: boolean, emit: Emit<T>): void {
  for (let i = from; i < cuts.length; ) {
    const to = runFrom(cuts, i);
    cutRun(cuts, i, to, nothingAfter && to === cuts.length, emit);
    i = to;
  }
}

/**
 * Cut minimal `[startMs, endMs)` spans at every boundary where the set of
 * concurrent distinct tasks changes, tagging each fragment with `share = 1 / N`.
 * Coalesces adjacent fragments of the same span that keep the same share.
 *
 * `followed`: spans that overlap none of these were left out of the list, and one of
 * them (of some length) ends later than all of these. It keeps the fragments in the
 * order the whole list would give; see `cutRun`.
 */
export function splitSpans(spans: readonly SplitSpanInput[], followed = false): SplitSpanFragment[] {
  const cuts: Cut<SplitSpanInput>[] = [];
  for (const span of spans) {
    if (span.endMs > span.startMs) cuts.push(newCut(span, span.task_id, span.startMs, span.endMs, cuts.length));
  }
  cuts.sort(byStart);
  const out: SplitSpanFragment[] = [];
  cutAll(cuts, 0, !followed, ({ of }, startMs, endMs, share) => {
    out.push({ id: of.id, task_id: of.task_id, startMs, endMs, share, focus: of.focus_factor ?? 1.0 });
  });
  return out;
}

/**
 * Union a set of fragments for ONE task (taking `max(share)` per sub-interval so
 * two overlapping offline entries on the same task count once), returning exact
 * unrounded minutes.
 */
export function unionFragmentMinutes(fragments: readonly SplitSpanFragment[]): number {
  return coveredMs(fragments, (f) => f.share) / MS_PER_MIN;
}

/**
 * Union a set of fragments for ONE task with focus_factor applied (taking
 * `max(share * focus)` per sub-interval, matching `mergeTimeEntries.effectiveMinutes`),
 * returning exact unrounded counted minutes.
 */
export function unionFragmentEffectiveMinutes(fragments: readonly SplitSpanFragment[]): number {
  return coveredMs(fragments, (f) => f.share * f.focus) / MS_PER_MIN;
}

/**
 * Union split fragments per task (so same-task offline double clock-ins count
 * once) and return exact unrounded minutes per `task_id` (pre-focus).
 */
export function splitMinutesByTask(fragments: readonly SplitSpanFragment[]): Map<string, number> {
  const byTask = new Map<string, SplitSpanFragment[]>();
  for (const frag of fragments) {
    const list = byTask.get(frag.task_id);
    if (list) list.push(frag);
    else byTask.set(frag.task_id, [frag]);
  }
  const totals = new Map<string, number>();
  for (const [taskId, list] of byTask) {
    const minutes = unionFragmentMinutes(list);
    if (minutes > 0) totals.set(taskId, minutes);
  }
  return totals;
}

/**
 * Union split fragments per task with focus_factor applied (`max(share * focus)`
 * per instant), returning exact unrounded counted minutes per `task_id`.
 */
export function splitEffectiveMinutesByTask(fragments: readonly SplitSpanFragment[]): Map<string, number> {
  const byTask = new Map<string, SplitSpanFragment[]>();
  for (const frag of fragments) {
    const list = byTask.get(frag.task_id);
    if (list) list.push(frag);
    else byTask.set(frag.task_id, [frag]);
  }
  const totals = new Map<string, number>();
  for (const [taskId, list] of byTask) {
    const minutes = unionFragmentEffectiveMinutes(list);
    if (minutes > 0) totals.set(taskId, minutes);
  }
  return totals;
}

/**
 * Summarize each span's split-credited minutes, focus-adjusted effective minutes,
 * wall minutes, and whether any portion of it overlapped another task.
 */
export function summarizeSplitSpans(spans: readonly SplitSpanInput[], followed = false): {
  fragments: SplitSpanFragment[];
  byEntry: Map<string, SplitEntrySummary>;
} {
  const fragments = splitSpans(spans, followed);
  const acc = new Map<string, { creditedMs: number; effectiveMs: number; wallMs: number; split: boolean }>();
  for (const f of fragments) {
    const dur = f.endMs - f.startMs;
    const prev = acc.get(f.id);
    if (prev) {
      prev.creditedMs += dur * f.share;
      prev.effectiveMs += dur * f.share * f.focus;
      prev.wallMs += dur;
      if (f.share < 1) prev.split = true;
    } else {
      acc.set(f.id, {
        creditedMs: dur * f.share,
        effectiveMs: dur * f.share * f.focus,
        wallMs: dur,
        split: f.share < 1,
      });
    }
  }
  const byEntry = new Map<string, SplitEntrySummary>();
  for (const [id, v] of acc) {
    byEntry.set(id, {
      minutes: v.creditedMs / MS_PER_MIN,
      effectiveMinutes: v.effectiveMs / MS_PER_MIN,
      wallMinutes: v.wallMs / MS_PER_MIN,
      split: v.split,
    });
  }
  return { fragments, byEntry };
}

// --- over a list of time entries ------------------------------------------------

/** What one list of entries is cut into, kept with the list. */
interface EntrySweep {
  /** The finished entries, by start. */
  readonly cuts: readonly Cut<TimeEntry>[];
  /** The running ones, in the order given. */
  readonly open: readonly { readonly entry: TimeEntry; readonly startMs: number; readonly at: number }[];
  /** The finished entries' pieces, in the order they have when something follows. */
  readonly pieces: readonly EntrySpan[];
  /** Whether two of the entries have one id (corrupt: ids are keys). */
  readonly idsRepeat: boolean;
  /** Each run of overlapping entries: where its cuts and its pieces begin, and when it is over. */
  readonly runs: readonly { readonly cutFrom: number; readonly pieceFrom: number; readonly endMs: number }[];
  /** The answer without running entries. */
  closed: readonly EntrySpan[] | null;
  /** The answer at the last instant asked about. */
  live: { readonly nowMs: number; readonly spans: readonly EntrySpan[] } | null;
}
const sweeps = new WeakMap<readonly TimeEntry[], EntrySweep>();

const pushSpan = (out: EntrySpan[]): Emit<TimeEntry> => (cut, startMs, endMs, share) => {
  out.push({ entry: cut.of, entryStartMs: cut.startMs, startMs, endMs, share });
};

function sweepOf(entries: readonly TimeEntry[]): EntrySweep {
  const kept = sweeps.get(entries);
  if (kept) return kept;
  const cuts: Cut<TimeEntry>[] = [];
  const open: { entry: TimeEntry; startMs: number; at: number }[] = [];
  const ids = new Set<Uuid>();
  let live = 0;
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at]!;
    if (entry.deleted_at !== null) continue;
    ids.add(entry.id);
    live += 1;
    const startMs = isoToEpochMillis(entry.started_at);
    if (entry.ended_at === null) {
      open.push({ entry, startMs, at });
      continue;
    }
    const endMs = isoToEpochMillis(entry.ended_at);
    if (endMs > startMs) cuts.push(newCut(entry, entry.task_id, startMs, endMs, at));
  }
  cuts.sort(byStart);
  const pieces: EntrySpan[] = [];
  const runs: { cutFrom: number; pieceFrom: number; endMs: number }[] = [];
  const emit = pushSpan(pieces);
  for (let i = 0; i < cuts.length; ) {
    const to = runFrom(cuts, i);
    let endMs = 0;
    for (let k = i; k < to; k += 1) endMs = Math.max(endMs, cuts[k]!.endMs);
    runs.push({ cutFrom: i, pieceFrom: pieces.length, endMs });
    cutRun(cuts, i, to, false, emit);
    i = to;
  }
  const sweep: EntrySweep = { cuts, open, pieces, idsRepeat: ids.size < live, runs, closed: null, live: null };
  sweeps.set(entries, sweep);
  return sweep;
}

/** The pieces when `tail` (sorted by start) takes the place of everything from run `run` on. */
function withTail(sweep: EntrySweep, run: number, tail: readonly Cut<TimeEntry>[]): EntrySpan[] {
  const out = sweep.pieces.slice(0, sweep.runs[run]?.pieceFrom ?? sweep.pieces.length);
  cutAll(tail, 0, true, pushSpan(out));
  return out;
}

/**
 * Closed, live entries cut into constant-share pieces. With `nowMs`, running
 * entries count as if they stopped now (for live displays); without it they are
 * left out, as every aggregate does with open entries (they are not facts yet).
 *
 * The result is memoised per input array (with `nowMs`, for the last instant asked
 * about), so per-task callers in a loop over the same list pay for the sweep once.
 * While a timer runs, only the entries that overlap it or follow its start are cut
 * again as `nowMs` moves on.
 */
export function splitEntrySpans(entries: readonly TimeEntry[], nowMs?: number): readonly EntrySpan[] {
  const sweep = sweepOf(entries);
  const running: Cut<TimeEntry>[] = [];
  if (nowMs !== undefined && sweep.open.length > 0) {
    if (sweep.live !== null && sweep.live.nowMs === nowMs) return sweep.live.spans;
    for (const { entry, startMs, at } of sweep.open) {
      if (nowMs > startMs) running.push(newCut(entry, entry.task_id, startMs, asEpochMillis(nowMs), at));
    }
  }
  const { cuts, runs } = sweep;
  if (running.length === 0) {
    // the last run is cut again: at the very last moment of all the order differs
    if (sweep.closed === null) {
      const last = runs.length - 1;
      sweep.closed = last < 0 || cuts.length - runs[last]!.cutFrom === 1 ? sweep.pieces : withTail(sweep, last, cuts.slice(runs[last]!.cutFrom));
    }
    return sweep.closed;
  }
  let earliest = Infinity;
  for (const cut of running) earliest = Math.min(earliest, cut.startMs);
  let run = runs.length;
  while (run > 0 && runs[run - 1]!.endMs > earliest) run -= 1;
  const spans = withTail(sweep, run, [...cuts.slice(runs[run]?.cutFrom ?? cuts.length), ...running].sort(byStart));
  sweep.live = { nowMs: nowMs!, spans };
  return spans;
}

/** The pieces of each task, tasks in the order they first appear (totals over tasks are added up in it). */
export function spansByTask(spans: Iterable<EntrySpan>): Map<Uuid, EntrySpan[]> {
  const byTask = new Map<Uuid, EntrySpan[]>();
  for (const span of spans) {
    const own = byTask.get(span.entry.task_id);
    if (own) own.push(span);
    else byTask.set(span.entry.task_id, [span]);
  }
  return byTask;
}

/**
 * day (or period) -> task -> pieces (`splitEntrySpans`), both in the order they first
 * appear, for the tasks `counts` takes. A piece goes where `bucketOf` puts its
 * ENTRY's start.
 */
export function spansByDayAndTask(
  entries: readonly TimeEntry[],
  nowMs: number | undefined,
  counts: (taskId: Uuid) => boolean,
  bucketOf: (entryStartMs: EpochMillis) => IsoDate | null,
): Map<IsoDate, Map<Uuid, EntrySpan[]>> {
  // rows that share an id go together, to where the last of them starts
  let dayOfId: Map<Uuid, IsoDate> | null = null;
  if (sweepOf(entries).idsRepeat) {
    dayOfId = new Map();
    for (const e of entries) {
      if (e.deleted_at === null && counts(e.task_id)) {
        const day = bucketOf(isoToEpochMillis(e.started_at));
        if (day !== null) dayOfId.set(e.id, day);
        else dayOfId.delete(e.id);
      }
    }
  }
  const byDay = new Map<IsoDate, Map<Uuid, EntrySpan[]>>();
  for (const span of splitEntrySpans(entries, nowMs)) {
    const taskId = span.entry.task_id;
    const day = dayOfId ? dayOfId.get(span.entry.id) : counts(taskId) ? bucketOf(span.entryStartMs as EpochMillis) : null;
    if (day === undefined || day === null) continue;
    let tasks = byDay.get(day);
    if (!tasks) byDay.set(day, (tasks = new Map()));
    const own = tasks.get(taskId);
    if (own) own.push(span);
    else tasks.set(taskId, [span]);
  }
  return byDay;
}

/** Minutes the pieces of ONE task cover, each instant once, its focus_factor applied (max per instant). */
export function effectiveSpanMinutes(spans: readonly EntrySpan[]): number {
  return coveredMs(spans, (s) => (s.entry.focus_factor ?? 1.0) * s.share) / MS_PER_MIN;
}

const splitEntries = new WeakMap<readonly EntrySpan[], SplitEntry[]>();

/** `splitEntrySpans` as entries: each piece a copy of its entry, with its own times and its `share`. */
export function splitConcurrent(entries: readonly TimeEntry[], nowMs?: number): SplitEntry[] {
  const spans = splitEntrySpans(entries, nowMs);
  const hit = splitEntries.get(spans);
  if (hit) return hit;
  const out = spans.map(({ entry, entryStartMs, startMs, endMs, share }): SplitEntry => {
    const whole = startMs === entryStartMs && endMs === (entry.ended_at === null ? nowMs : isoToEpochMillis(entry.ended_at));
    return {
      ...entry,
      // untouched when the entry was never split: byte-identical to before
      started_at: whole ? entry.started_at : epochMillisToIso(startMs),
      ended_at: whole && entry.ended_at !== null ? entry.ended_at : epochMillisToIso(endMs),
      share,
    };
  });
  splitEntries.set(spans, out);
  return out;
}

const summaryCache = new WeakMap<readonly TimeEntry[], Map<Uuid, SplitEntrySummary>>();

/**
 * Per-entry split summary over `entries` (memoised per array when `nowMs` is
 * omitted). Split shares ignore `focus_factor`; `effectiveMinutes` applies
 * `focus_factor` afterward as a separate multiple.
 */
export function splitEntrySummaries(
  entries: readonly TimeEntry[],
  nowMs?: number,
): Map<Uuid, SplitEntrySummary> {
  if (nowMs === undefined) {
    const hit = summaryCache.get(entries);
    if (hit) return hit;
  }
  const acc = new Map<Uuid, { creditedMs: number; effectiveMs: number; wallMs: number; split: boolean }>();
  for (const { entry, startMs, endMs, share } of splitEntrySpans(entries, nowMs)) {
    const dur = endMs - startMs;
    const focus = entry.focus_factor ?? 1.0;
    const prev = acc.get(entry.id);
    if (prev) {
      prev.creditedMs += dur * share;
      prev.effectiveMs += dur * share * focus;
      prev.wallMs += dur;
      if (share < 1) prev.split = true;
    } else {
      acc.set(entry.id, {
        creditedMs: dur * share,
        effectiveMs: dur * share * focus,
        wallMs: dur,
        split: share < 1,
      });
    }
  }
  const out = new Map<Uuid, SplitEntrySummary>();
  for (const [id, v] of acc) {
    out.set(id, {
      minutes: v.creditedMs / MS_PER_MIN,
      effectiveMinutes: v.effectiveMs / MS_PER_MIN,
      wallMinutes: v.wallMs / MS_PER_MIN,
      split: v.split,
    });
  }
  if (nowMs === undefined) summaryCache.set(entries, out);
  return out;
}
