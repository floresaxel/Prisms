/**
 * Long sessions: a timer left running far longer than anyone really works.
 *
 * - Past `LONG_SESSION_WARN_MS` (6 h) a session gets a `long_session` review
 *   item (kind `over_6h`) asking whether that was intentional. It fires for a
 *   timer that is still running AND for one already closed that ran that long
 *   (e.g. clocked out offline, or clocked out between two scans).
 * - Past `AUTO_CLOCK_OUT_MS` (12 h) a still-running timer is closed by the
 *   server at exactly `started_at + 12 h` and gets a review item of kind
 *   `auto_clock_out`; any still-open `over_6h` item for it is superseded.
 *
 * From the Review inbox the user confirms the time, or fixes it with
 * `timer.adjust` (a closed entry's `ended_at`) / `timer.clock_out` at a chosen
 * time (a still-running one). `planLongSessionScan` is the pure decision the
 * `timer.long_session_scan` job applies, so it is testable without Postgres.
 */
import { domainError } from '../domain/errors';
import type { IsoDateTime, Uuid } from '../domain/primitives';
import { err, ok, type Result } from '../domain/result';
import { asEpochMillis, epochMillisToIso, isoToEpochMillis } from '../time/instant';

export const LONG_SESSION_WARN_MS = 6 * 3_600_000;
/** A timer still running this long is clocked out by the server (was 24 h until 2026-12). */
export const AUTO_CLOCK_OUT_HOURS = 12;
export const AUTO_CLOCK_OUT_MS = AUTO_CLOCK_OUT_HOURS * 3_600_000;
/** Closed sessions are only re-examined this far back (keeps the scan cheap). */
export const LONG_SESSION_LOOKBACK_MS = 48 * 3_600_000;
/** Client/server clock skew tolerated on a user-chosen clock-out time. */
export const CLOCK_SKEW_MS = 5 * 60_000;

export const LONG_SESSION_KINDS = ['over_6h', 'auto_clock_out'] as const;
export type LongSessionKind = (typeof LONG_SESSION_KINDS)[number];

/** The JSON `detail` of a `long_session` review item. */
export interface LongSessionDetail {
  kind: LongSessionKind;
  entry_id: Uuid;
  task_id: Uuid;
  started_at: IsoDateTime;
  /** The end the server saw when it flagged the session (null = still running). */
  ended_at: IsoDateTime | null;
}

export function parseLongSessionDetail(detail: unknown): LongSessionDetail | null {
  let d: unknown = detail;
  if (typeof d === 'string') {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  if (typeof d !== 'object' || d === null) return null;
  const r = d as Record<string, unknown>;
  if (!LONG_SESSION_KINDS.includes(r['kind'] as LongSessionKind)) return null;
  if (typeof r['entry_id'] !== 'string' || typeof r['task_id'] !== 'string' || typeof r['started_at'] !== 'string') return null;
  return {
    kind: r['kind'] as LongSessionKind,
    entry_id: r['entry_id'],
    task_id: r['task_id'],
    started_at: r['started_at'],
    ended_at: typeof r['ended_at'] === 'string' ? r['ended_at'] : null,
  };
}

/** Where the server caps a timer it closes automatically. */
export function autoClockOutAt(startedAt: IsoDateTime): IsoDateTime {
  return epochMillisToIso(asEpochMillis(isoToEpochMillis(startedAt) + AUTO_CLOCK_OUT_MS));
}

export interface ScanEntry {
  id: Uuid;
  task_id: Uuid;
  started_at: IsoDateTime;
  ended_at: IsoDateTime | null;
}

export interface ScanItem {
  id: Uuid;
  status: 'open' | 'resolved' | 'dismissed';
  detail: LongSessionDetail;
}

export interface LongSessionScanPlan {
  /** Still-running entries to close, with the capped end time. */
  autoClose: { entryId: Uuid; endedAt: IsoDateTime }[];
  /** New review items to create. */
  flag: LongSessionDetail[];
  /** Open `over_6h` items made moot by an auto clock-out. */
  supersede: Uuid[];
}

/**
 * Decide what one scan does for one user. Idempotent: a session is flagged at
 * most once per kind (in ANY status — a confirmed session is never re-asked),
 * and an auto-closed session is never also flagged `over_6h` afterwards.
 */
export function planLongSessionScan(entries: readonly ScanEntry[], items: readonly ScanItem[], nowMs: number): LongSessionScanPlan {
  const has = new Set(items.map((i) => `${i.detail.entry_id}:${i.detail.kind}`));
  const anyFor = new Set(items.map((i) => i.detail.entry_id));
  const plan: LongSessionScanPlan = { autoClose: [], flag: [], supersede: [] };

  for (const e of entries) {
    const start = isoToEpochMillis(e.started_at);
    if (e.ended_at === null) {
      const elapsed = nowMs - start;
      if (elapsed > AUTO_CLOCK_OUT_MS) {
        const endedAt = autoClockOutAt(e.started_at);
        plan.autoClose.push({ entryId: e.id, endedAt });
        if (!has.has(`${e.id}:auto_clock_out`)) {
          plan.flag.push({ kind: 'auto_clock_out', entry_id: e.id, task_id: e.task_id, started_at: e.started_at, ended_at: endedAt });
        }
        for (const i of items) if (i.detail.entry_id === e.id && i.detail.kind === 'over_6h' && i.status === 'open') plan.supersede.push(i.id);
      } else if (elapsed > LONG_SESSION_WARN_MS && !has.has(`${e.id}:over_6h`)) {
        plan.flag.push({ kind: 'over_6h', entry_id: e.id, task_id: e.task_id, started_at: e.started_at, ended_at: null });
      }
      continue;
    }
    const end = isoToEpochMillis(e.ended_at);
    if (end < nowMs - LONG_SESSION_LOOKBACK_MS) continue;
    if (end - start > LONG_SESSION_WARN_MS && !anyFor.has(e.id)) {
      plan.flag.push({ kind: 'over_6h', entry_id: e.id, task_id: e.task_id, started_at: e.started_at, ended_at: e.ended_at });
    }
  }
  return plan;
}

/**
 * The review-item title stored when a session is flagged. A snapshot: the amount
 * is not in it, because the session may still be running, or its clock-out may
 * not have reached the server yet. Screens show `longSessionHeadline` instead.
 */
export function longSessionTitle(kind: LongSessionKind, taskTitle: string): string {
  return kind === 'auto_clock_out'
    ? `Clocked out of "${taskTitle}" automatically after ${AUTO_CLOCK_OUT_HOURS} hours`
    : `Clocked in to "${taskTitle}" for over 6 hours — was that intentional?`;
}

/** An amount of time in whole minutes: "7h 05m", or "26m" under an hour. */
function amountOfTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours === 0 ? `${minutes}m` : `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/**
 * The headline of an `over_6h` warning, with the time spent clocked in as the
 * LIVE entry has it (up to now while it runs). A session that turns out not to be
 * long after all — the clock-out synced after it was flagged, or was corrected
 * since — is only asked to be confirmed. null when the stored title says it best:
 * an automatic clock-out (it names its hours), or a length that isn't known.
 */
export function longSessionHeadline(
  session: { detail: LongSessionDetail; entry: { started_at: IsoDateTime; ended_at: IsoDateTime | null } | null; taskTitle: string },
  nowMs: number,
): string | null {
  const { detail, entry, taskTitle } = session;
  if (detail.kind !== 'over_6h') return null;
  const { started_at, ended_at } = entry ?? detail;
  if (entry === null && ended_at === null) return null;
  const ms = (ended_at === null ? nowMs : isoToEpochMillis(ended_at)) - isoToEpochMillis(started_at);
  return `Clocked in to "${taskTitle}" for ${amountOfTime(ms)} — ${ms > LONG_SESSION_WARN_MS ? 'was that intentional?' : 'is that right?'}`;
}

/** A time entry as the timer.adjust / timer.delete checks read it. */
export interface CheckedEntry {
  started_at: IsoDateTime;
  ended_at: IsoDateTime | null;
  original_started_at?: IsoDateTime | null;
  original_ended_at?: IsoDateTime | null;
  edited?: boolean;
  deleted_at?: IsoDateTime | null;
}

/** True when a time entry is flagged as edited by hand (the stored `edited` column, shown as `*`). */
export function isTimeEntryEdited(entry: { edited?: boolean | null }): boolean {
  return entry.edited === true;
}

/** True when the start or end sits away from its captured original instant. */
function differsFromOriginal(entry: {
  started_at: IsoDateTime;
  ended_at: IsoDateTime | null;
  original_started_at?: IsoDateTime | null;
  original_ended_at?: IsoDateTime | null;
}): boolean {
  const origStart = entry.original_started_at ?? null;
  const origEnd = entry.original_ended_at ?? null;
  if (origStart !== null && isoToEpochMillis(origStart) !== isoToEpochMillis(entry.started_at)) return true;
  if (origEnd !== null && (entry.ended_at === null || isoToEpochMillis(origEnd) !== isoToEpochMillis(entry.ended_at))) return true;
  return false;
}

/** The fields `timer.adjust` writes: the moved instants, their originals, and the `edited` flag. */
export interface AdjustFields {
  started_at?: IsoDateTime;
  ended_at?: IsoDateTime | null;
  original_started_at?: IsoDateTime | null;
  original_ended_at?: IsoDateTime | null;
  edited: boolean;
}

/**
 * Pure field transition for `timer.adjust` (shared by server dispatcher and
 * client optimistic effects). Preserves the very first pre-edit instant in
 * `original_started_at` / `original_ended_at`, clears an original marker if
 * edited back to the original instant, and restores both on `restore: true`.
 * Always sets the stored `edited` flag: true while the session sits away from
 * what was recorded, false once it is back (by hand or by restore).
 */
export function resolveAdjustFields(
  entry: CheckedEntry,
  payload: { started_at?: IsoDateTime; ended_at?: IsoDateTime; restore?: true },
): AdjustFields {
  const origStart = entry.original_started_at ?? null;
  const origEnd = entry.original_ended_at ?? null;
  if (payload.restore === true) {
    return {
      started_at: origStart ?? entry.started_at,
      ...(entry.ended_at !== null ? { ended_at: origEnd ?? entry.ended_at } : {}),
      original_started_at: null,
      original_ended_at: null,
      edited: false,
    };
  }
  const fields: Omit<AdjustFields, 'edited'> = {};
  if (payload.started_at !== undefined) {
    fields.started_at = payload.started_at;
    const nextMs = isoToEpochMillis(payload.started_at);
    if (origStart === null) {
      if (nextMs !== isoToEpochMillis(entry.started_at)) fields.original_started_at = entry.started_at;
    } else if (nextMs === isoToEpochMillis(origStart)) {
      fields.original_started_at = null;
    }
  }
  if (payload.ended_at !== undefined) {
    fields.ended_at = payload.ended_at;
    const nextMs = isoToEpochMillis(payload.ended_at);
    if (origEnd === null) {
      if (entry.ended_at !== null && nextMs !== isoToEpochMillis(entry.ended_at)) fields.original_ended_at = entry.ended_at;
    } else if (nextMs === isoToEpochMillis(origEnd)) {
      fields.original_ended_at = null;
    }
  }
  const edited = differsFromOriginal({
    started_at: fields.started_at ?? entry.started_at,
    ended_at: fields.ended_at !== undefined ? fields.ended_at : entry.ended_at,
    original_started_at: fields.original_started_at !== undefined ? fields.original_started_at : origStart,
    original_ended_at: fields.original_ended_at !== undefined ? fields.original_ended_at : origEnd,
  });
  return { ...fields, edited };
}

/**
 * `timer.adjust`: correct when a session started and/or when a CLOSED one ended
 * (long-session review, task details › time log), or restore the original
 * timestamps (`restore: true`). A running session may move its start, but its
 * end comes from clocking out (`timer.clock_out` takes any end time). The start
 * must come before the end (I6) — before now, for a running one — and neither
 * can be in the future. The end alone may be moved back ONTO the start: a session
 * trimmed to nothing, which counts 0 minutes.
 */
export function checkAdjustEntry(
  entry: CheckedEntry | undefined,
  entryId: Uuid,
  payload: { started_at?: IsoDateTime; ended_at?: IsoDateTime; restore?: true },
  nowMs: number,
): Result<void> {
  if (!entry || (entry.deleted_at ?? null) !== null) return err(domainError('E_NOT_FOUND', `time entry ${entryId} does not exist`));
  if (payload.restore === true) {
    const startIso = entry.original_started_at ?? entry.started_at;
    const endIso = entry.ended_at === null ? null : (entry.original_ended_at ?? entry.ended_at);
    if (endIso !== null && !(isoToEpochMillis(endIso) > isoToEpochMillis(startIso))) {
      return err(domainError('E_INVALID_INTERVAL', 'ends_at must be after starts_at (I6)'));
    }
    return ok(undefined);
  }
  if (payload.ended_at !== undefined && entry.ended_at === null) {
    return err(domainError('E_TIMER_ALREADY_RUNNING', `time entry ${entryId} is still running; clock out instead`));
  }
  const start = isoToEpochMillis(payload.started_at ?? entry.started_at);
  const endIso = payload.ended_at ?? entry.ended_at;
  if (start > nowMs + CLOCK_SKEW_MS) return err(domainError('E_INVALID_INTERVAL', 'a session cannot start in the future'));
  if (endIso === null) return ok(undefined);
  const end = isoToEpochMillis(endIso);
  const trimmedToNothing = end === start && payload.ended_at !== undefined;
  if (!(end > start) && !trimmedToNothing) return err(domainError('E_INVALID_INTERVAL', 'ends_at must be after starts_at (I6)'));
  if (end > nowMs + CLOCK_SKEW_MS) return err(domainError('E_INVALID_INTERVAL', 'a session cannot end in the future'));
  return ok(undefined);
}

/**
 * `timer.delete`: take a CLOSED session off the log. A running one is clocked
 * out first, so stopping and discarding stay two deliberate steps.
 */
export function checkDeleteEntry(entry: CheckedEntry | undefined, entryId: Uuid): Result<void> {
  if (!entry) return err(domainError('E_NOT_FOUND', `time entry ${entryId} does not exist`));
  if (entry.ended_at === null) {
    return err(domainError('E_TIMER_ALREADY_RUNNING', `time entry ${entryId} is still running; clock out first`));
  }
  return ok(undefined);
}
