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
import type { Uuid } from '../domain/primitives';
import { asEpochMillis, epochMillisToIso as toIso, isoToEpochMillis } from '../time/instant';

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

const cache = new WeakMap<readonly TimeEntry[], SplitEntry[]>();
/** The live (`nowMs`) sweep, kept for the last instant asked about per input array. */
const liveCache = new WeakMap<readonly TimeEntry[], { nowMs: number; out: SplitEntry[] }>();
const summaryCache = new WeakMap<readonly TimeEntry[], Map<Uuid, SplitEntrySummary>>();

/**
 * Cut minimal `[startMs, endMs)` spans at every boundary where the set of
 * concurrent distinct tasks changes, tagging each fragment with `share = 1 / N`.
 * Coalesces adjacent fragments of the same span that keep the same share.
 */
export function splitSpans(spans: readonly SplitSpanInput[]): SplitSpanFragment[] {
  const ivs: SplitSpanInput[] = [];
  for (const iv of spans) {
    if (iv.endMs > iv.startMs) ivs.push(iv);
  }
  if (ivs.length === 0) return [];

  const out: SplitSpanFragment[] = [];
  const bounds = Array.from(new Set(ivs.flatMap((iv) => [iv.startMs, iv.endMs]))).sort((a, b) => a - b);
  const current = new Map<SplitSpanInput, { start: number; end: number; share: number }>();
  const flush = (iv: SplitSpanInput, frag: { start: number; end: number; share: number }) => {
    out.push({
      id: iv.id,
      task_id: iv.task_id,
      startMs: frag.start,
      endMs: frag.end,
      share: frag.share,
      focus: iv.focus_factor ?? 1.0,
    });
  };

  const byStart = [...ivs].sort((a, b) => a.startMs - b.startMs);
  const active: SplitSpanInput[] = [];
  let next = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const lo = bounds[i]!;
    const hi = bounds[i + 1]!;
    while (next < byStart.length && byStart[next]!.startMs <= lo) active.push(byStart[next++]!);
    for (let j = active.length - 1; j >= 0; j -= 1) {
      const iv = active[j]!;
      if (iv.endMs <= lo) {
        const frag = current.get(iv);
        if (frag) flush(iv, frag);
        current.delete(iv);
        active.splice(j, 1);
      }
    }
    if (active.length === 0) continue;
    const tasks = new Set(active.map((iv) => iv.task_id)).size;
    const share = 1 / tasks;
    for (const iv of active) {
      const frag = current.get(iv);
      if (frag && frag.share === share && frag.end === lo) frag.end = hi;
      else {
        if (frag) flush(iv, frag);
        current.set(iv, { start: lo, end: hi, share });
      }
    }
  }
  for (const [iv, frag] of current) flush(iv, frag);
  return out;
}

/**
 * Union a set of fragments for ONE task (taking `max(share)` per sub-interval so
 * two overlapping offline entries on the same task count once), returning exact
 * unrounded minutes.
 */
export function unionFragmentMinutes(fragments: readonly SplitSpanFragment[]): number {
  if (fragments.length === 0) return 0;
  const bounds = Array.from(new Set(fragments.flatMap((f) => [f.startMs, f.endMs]))).sort((a, b) => a - b);
  let totalMs = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const lo = bounds[i]!;
    const hi = bounds[i + 1]!;
    let maxShare = 0;
    for (const f of fragments) {
      if (f.startMs <= lo && f.endMs >= hi && f.share > maxShare) maxShare = f.share;
    }
    if (maxShare > 0) totalMs += (hi - lo) * maxShare;
  }
  return totalMs / MS_PER_MIN;
}

/**
 * Union a set of fragments for ONE task with focus_factor applied (taking
 * `max(share * focus)` per sub-interval, matching `mergeTimeEntries.effectiveMinutes`),
 * returning exact unrounded counted minutes.
 */
export function unionFragmentEffectiveMinutes(fragments: readonly SplitSpanFragment[]): number {
  if (fragments.length === 0) return 0;
  const bounds = Array.from(new Set(fragments.flatMap((f) => [f.startMs, f.endMs]))).sort((a, b) => a - b);
  let totalMs = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const lo = bounds[i]!;
    const hi = bounds[i + 1]!;
    let maxEff = 0;
    for (const f of fragments) {
      if (f.startMs <= lo && f.endMs >= hi) {
        const eff = f.share * f.focus;
        if (eff > maxEff) maxEff = eff;
      }
    }
    if (maxEff > 0) totalMs += (hi - lo) * maxEff;
  }
  return totalMs / MS_PER_MIN;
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
export function summarizeSplitSpans(spans: readonly SplitSpanInput[]): {
  fragments: SplitSpanFragment[];
  byEntry: Map<string, SplitEntrySummary>;
} {
  const fragments = splitSpans(spans);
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

/**
 * Closed, live entries cut into constant-share fragments. With `nowMs`, running
 * entries count as if they stopped now (for live displays); without it they are
 * left out, as every aggregate does with open entries (they are not facts yet).
 * The result is memoised per input array (with `nowMs`, for the last instant
 * asked about), so per-task callers in a loop over the same list pay for the
 * sweep once.
 */
export function splitConcurrent(entries: readonly TimeEntry[], nowMs?: number): SplitEntry[] {
  if (nowMs === undefined) {
    const hit = cache.get(entries);
    if (hit) return hit;
  } else {
    const hit = liveCache.get(entries);
    if (hit && hit.nowMs === nowMs) return hit.out;
  }

  interface Iv { e: TimeEntry; s: number; t: number }
  const ivs: Iv[] = [];
  for (const e of entries) {
    if (e.deleted_at !== null) continue;
    const s = isoToEpochMillis(e.started_at);
    const t = e.ended_at !== null ? isoToEpochMillis(e.ended_at) : nowMs;
    if (t === undefined || t <= s) continue;
    ivs.push({ e, s, t });
  }

  const out: SplitEntry[] = [];
  const bounds = Array.from(new Set(ivs.flatMap((iv) => [iv.s, iv.t]))).sort((a, b) => a - b);
  // the open fragment per entry index, extended while its share holds
  const current = new Map<Iv, { start: number; end: number; share: number }>();
  const flush = (iv: Iv, frag: { start: number; end: number; share: number }) => {
    const whole = frag.start === iv.s && frag.end === iv.t;
    out.push({
      ...iv.e,
      // untouched when the entry was never split: byte-identical to before
      started_at: whole ? iv.e.started_at : epochMillisToIso(frag.start),
      ended_at: whole && iv.e.ended_at !== null ? iv.e.ended_at : epochMillisToIso(frag.end),
      share: frag.share,
    });
  };

  // sweep in boundary order; `ivs` sorted by start lets us admit them in turn
  const byStart = [...ivs].sort((a, b) => a.s - b.s);
  const active: Iv[] = [];
  let next = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const lo = bounds[i]!;
    const hi = bounds[i + 1]!;
    while (next < byStart.length && byStart[next]!.s <= lo) active.push(byStart[next++]!);
    for (let j = active.length - 1; j >= 0; j -= 1) {
      const iv = active[j]!;
      if (iv.t <= lo) {
        const frag = current.get(iv);
        if (frag) flush(iv, frag);
        current.delete(iv);
        active.splice(j, 1);
      }
    }
    if (active.length === 0) continue;
    const tasks = new Set(active.map((iv) => iv.e.task_id)).size;
    const share = 1 / tasks;
    for (const iv of active) {
      const frag = current.get(iv);
      if (frag && frag.share === share && frag.end === lo) frag.end = hi;
      else {
        if (frag) flush(iv, frag);
        current.set(iv, { start: lo, end: hi, share });
      }
    }
  }
  for (const [iv, frag] of current) flush(iv, frag);

  if (nowMs === undefined) cache.set(entries, out);
  else liveCache.set(entries, { nowMs, out });
  return out;
}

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
  for (const frag of splitConcurrent(entries, nowMs)) {
    if (frag.ended_at === null) continue;
    const dur = Math.max(0, isoToEpochMillis(frag.ended_at) - isoToEpochMillis(frag.started_at));
    if (dur <= 0) continue;
    const focus = frag.focus_factor ?? 1.0;
    const prev = acc.get(frag.id);
    if (prev) {
      prev.creditedMs += dur * frag.share;
      prev.effectiveMs += dur * frag.share * focus;
      prev.wallMs += dur;
      if (frag.share < 1) prev.split = true;
    } else {
      acc.set(frag.id, {
        creditedMs: dur * frag.share,
        effectiveMs: dur * frag.share * focus,
        wallMs: dur,
        split: frag.share < 1,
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
