/**
 * The day log's Clocked section, collapsed.
 *
 * The card shows ONE row per task with its total for the day, beside a vertical
 * bar of the whole logical day on which every clocked session is a highlighted
 * region. "All logs" opens a popup with every individual session and a taller bar.
 *
 * Highlighting works the same in both places:
 *  - hover a row (or a bar region) → every session of that TASK stays in colour,
 *    everything else — rows and bar regions alike — greys out;
 *  - click a single log (or a bar region) → only THAT session and its region stay
 *    in colour. Click it again to let go.
 * A click pin outranks hover: the pointer is still over the log just clicked, and
 * letting its hover take over would widen the pin straight back to the whole task.
 *
 * Clicking a task row on the card opens that task's details card (outside a
 * `TaskDetailProvider` it pins the task instead).
 *
 * On the Journal screen (`inline`) there is no popup: "All logs" swaps the task rows
 * for the sessions, beside the same bar, and "By task" swaps them back.
 *
 * Nothing here edits anything. The controls only change what is in view. (What a
 * session's own button does, `sessionTool`, is the caller's.)
 */
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { formatDayLogDuration, formatDayLogTime, type DayLogClockedEntry, type DayLogTimezoneChangeEntry } from '@prisms/core';
import { Ic, Modal } from '@prisms/ui';

import {
  buildClockedDay,
  dayBounds,
  dayTicks,
  focusState,
  nowFrac,
  usableZone,
  type ClockedSegment,
  type ClockFocus,
  type DayTick,
} from '../clocked-day';
import { dateText } from '../date-text';
import { describeTimezone } from '../timezones';
import { DayLogContext } from './DayLogContext';
import { EditedAsterisk, RestoreLogModal, type RestoreTarget } from './RestoreLogModal';
import { useOptionalTaskDetail } from './TaskDetail';
import { tr } from '../terms';

/**
 * The colour of a task's vision, when known: it overrides the task's own tone
 * (`--ct`), so a task's pentagon in the list and its sessions on the day bar —
 * which share that variable — wear the same colour, the vision's, like every
 * other project pentagon. Without one the tone stays.
 */
const ctStyle = (hex: string | null | undefined): CSSProperties | undefined => (hex ? ({ '--ct': hex } as CSSProperties) : undefined);

const sameFocus = (a: ClockFocus, b: ClockFocus) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    (a.kind === 'task' ? a.taskId === b.taskId : a.entryId === (b as { entryId: string }).entryId));

/** Hover + click-pin highlighting; the pin wins while it is set. */
function useClockFocus() {
  const [hover, setHover] = useState<ClockFocus>(null);
  const [pinned, setPinned] = useState<ClockFocus>(null);
  return {
    focus: pinned ?? hover,
    pinned,
    hover: (f: ClockFocus) => setHover(f),
    toggle: (f: ClockFocus) => setPinned((p) => (sameFocus(p, f) ? null : f)),
    clear: () => {
      setHover(null);
      setPinned(null);
    },
  };
}

/**
 * The time, once a minute, so a running session and the "now" line keep moving —
 * while there is either: a day that is over, with nothing running, stays as it is.
 */
function useNow(entries: readonly DayLogClockedEntry[], bounds: ReturnType<typeof dayBounds>): number {
  const [tick, setTick] = useState(0);
  // read again when the day or its sessions change, not only on the tick
  const now = useMemo(() => Date.now(), [tick, entries, bounds]);
  const moving = now < bounds.endMs || entries.some((e) => e.ended_at === null);
  useEffect(() => {
    if (!moving) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [moving]);
  return now;
}

/** '2026-11-17' → 'Tue 17 Nov' (UTC parse, so the label never drifts a day). */
function dayLabel(date: string): string {
  return dateText(new Date(`${date}T00:00:00Z`), 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function DayBar({
  segments,
  ticks,
  now,
  focus,
  tall,
  testId,
  segTestId,
  describe,
  hexOfTask,
  onHover,
  onPick,
}: {
  segments: ClockedSegment[];
  ticks: DayTick[];
  now: number | null;
  focus: ClockFocus;
  tall?: boolean;
  testId: string;
  segTestId: (entryId: string) => string;
  describe: (entryId: string) => string;
  hexOfTask: ReadonlyMap<string, string>;
  onHover: (f: ClockFocus) => void;
  onPick: (f: ClockFocus) => void;
}) {
  return (
    <div className={`px-cbar${tall ? ' px-cbar--tall' : ''}`} data-testid={testId}>
      <div className="px-cbar-ticks" aria-hidden="true">
        {ticks.map((t, i) => (
          <span key={i} className="px-cbar-tick" style={{ top: `${t.frac * 100}%` }}>
            {t.label}
          </span>
        ))}
      </div>
      <div className="px-cbar-track" role="img" aria-label={`Time clocked across the day: ${segments.length} session${segments.length === 1 ? '' : 's'}`}>
        {ticks.slice(1, -1).map((t, i) => (
          <span key={i} className="px-cbar-grid" style={{ top: `${t.frac * 100}%` }} aria-hidden="true" />
        ))}
        {segments.map((s) => (
          <div
            key={s.entryId}
            className={`px-cbar-seg px-ctone-${s.tone}${s.running ? ' px-cbar-seg--live' : ''}`}
            data-testid={segTestId(s.entryId)}
            data-state={focusState(focus, s)}
            title={describe(s.entryId)}
            style={{
              top: `${s.top * 100}%`,
              height: `${s.height * 100}%`,
              left: `${(s.lane / s.lanes) * 100}%`,
              width: `${100 / s.lanes}%`,
              ...ctStyle(hexOfTask.get(s.taskId)),
            }}
            onMouseEnter={() => onHover({ kind: 'task', taskId: s.taskId })}
            onMouseLeave={() => onHover(null)}
            onClick={(e) => {
              e.stopPropagation();
              onPick({ kind: 'entry', entryId: s.entryId, taskId: s.taskId });
            }}
          />
        ))}
      </div>
      {/* Outside the track, which clips to its rounded corners: there, a line at
          the very top or bottom of the day read as a blob, not a marker. */}
      {now !== null && <span className="px-cbar-now" style={{ top: `${now * 100}%` }} aria-hidden="true" data-testid={`${testId}-now`} />}
    </div>
  );
}

/**
 * A timezone change in `All logs`: when it happened (in the zone the account is in
 * now, like every time here), from where to where with each zone's offset at that
 * moment, and whether the device moved or the zone was picked by hand. A note, not
 * a log: nothing to hover or pin.
 */
/** "New York, America" → "New York" (the full zone is in the row's tooltip). */
const city = (place: string) => place.split(',')[0] ?? place;

function TimezoneChangeRow({ c, at }: { c: DayLogTimezoneChangeEntry; at: (ts: string) => string }) {
  const when = new Date(c.changed_at);
  const from = describeTimezone(c.from_timezone, when);
  const to = describeTimezone(c.to_timezone, when);
  const offsets = from.offset && to.offset ? `(${from.offset} → ${to.offset})` : '';
  return (
    <li className="px-clk-tz" data-testid={`daylog-tz-${c.change_id}`} title={`Timezone changed: ${c.from_timezone} → ${c.to_timezone}`}>
      <Ic name="clock" className="px-ic px-clk-tz-ic" />
      <span className="px-daylog-time px-num">{at(c.changed_at)}</span>
      <span className="px-clk-main">
        <span className="px-daylog-title">
          Timezone changed · {city(from.place)} → {city(to.place)}
        </span>
        <span className="px-clk-tz-sub">
          {offsets}
          {offsets && ' · '}
          {c.cause === 'manual' ? 'set by hand' : 'this device moved'} · clocked time unchanged
        </span>
      </span>
    </li>
  );
}

export function ClockedSection({
  entries,
  totalMinutes,
  truncated,
  date,
  dayResetHour,
  timezone,
  timezoneChanges = [],
  onRestoreEntry,
  visionHex,
  inline = false,
  sessionTool,
}: {
  entries: DayLogClockedEntry[];
  totalMinutes: number;
  /** Sessions the day log's cap left out of `entries`. */
  truncated: number;
  date: string;
  dayResetHour: number;
  timezone: string;
  /** The day's timezone changes: listed in `All logs` among the sessions, by time. */
  timezoneChanges?: DayLogTimezoneChangeEntry[];
  /** Optional override for restoring an edited entry (defaults to TaskDetailProvider's restoreEntry). */
  onRestoreEntry?: (entryId: string) => Promise<void>;
  /** A vision's colour by id (see `useVisionHex`); without it tasks keep their own tones. */
  visionHex?: (visionId: string | null | undefined) => string | null;
  /** Sessions open in place of the task rows, not in a popup. */
  inline?: boolean;
  /** Stands where a finished session's duration does (inline only). */
  sessionTool?: (entry: DayLogClockedEntry) => ReactNode;
}) {
  const zone = useMemo(() => usableZone(timezone), [timezone]);
  const bounds = useMemo(() => dayBounds(date, dayResetHour, zone), [date, dayResetHour, zone]);
  const ticks = useMemo(() => dayTicks(date, dayResetHour, zone, bounds), [date, dayResetHour, zone, bounds]);
  const nowMs = useNow(entries, bounds);
  const day = useMemo(() => buildClockedDay(entries, bounds, nowMs), [entries, bounds, nowMs]);
  const now = nowFrac(bounds, nowMs);
  const card = useClockFocus();
  const pop = useClockFocus();
  const [open, setOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  // a task row on the card opens that task's details card (pins it when there is no card to open)
  const detail = useOptionalTaskDetail();
  const restoreHandler = onRestoreEntry ?? detail?.restoreEntry;

  const at = (ts: string) => formatDayLogTime(ts, timezone);
  const byId = useMemo(() => new Map(entries.map((e) => [e.entry_id, e])), [entries]);
  const rangeOf = (e: DayLogClockedEntry) => `${at(e.started_at)}–${e.ended_at === null ? 'now' : at(e.ended_at)}`;
  const describe = (entryId: string) => {
    const e = byId.get(entryId);
    if (!e) return '';
    const dur = e.minutes === null ? 'running' : `${formatDayLogDuration(e.minutes)}${e.split ? ' · split' : ''}${e.edited ? ' *' : ''}`;
    return `${rangeOf(e)} · ${dur} · ${e.title || '(untitled)'}`;
  };
  const toneOf = new Map(day.tasks.map((t) => [t.taskId, t.tone]));
  // each task's vision colour, where its vision is known (a task's sessions share it)
  const hexOfTask = useMemo(() => {
    const m = new Map<string, string>();
    if (!visionHex) return m;
    for (const e of entries) {
      const hex = visionHex(e.vision?.id);
      if (hex) m.set(e.task_id, hex);
    }
    return m;
  }, [entries, visionHex]);
  const logs = open ? [...entries].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at)) : [];
  // `All logs`: every session and every timezone change, in the order they happened
  const timeline: ({ kind: 'log'; ms: number; e: DayLogClockedEntry } | { kind: 'tz'; ms: number; c: DayLogTimezoneChangeEntry })[] = [
    ...logs.map((e) => ({ kind: 'log' as const, ms: Date.parse(e.started_at), e })),
    ...(open ? timezoneChanges : []).map((c) => ({ kind: 'tz' as const, ms: Date.parse(c.changed_at), c })),
  ].sort((a, b) => a.ms - b.ms);
  const zones = timezoneChanges.length;

  function close() {
    setOpen(false);
    pop.clear();
  }

  /** Every session (and timezone change) in the order they happened, highlighted through `f0`. */
  const logList = (f0: ReturnType<typeof useClockFocus>) => (
    <ul className="px-clk-logs">
      {timeline.map((item) => {
        if (item.kind === 'tz') return <TimezoneChangeRow key={`tz-${item.c.change_id}`} c={item.c} at={at} />;
        const e = item.e;
        const tool = inline && e.minutes !== null ? sessionTool?.(e) : null;
        const f: ClockFocus = { kind: 'entry', entryId: e.entry_id, taskId: e.task_id };
        return (
          <li key={e.entry_id} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button
              type="button"
              className="px-clk-log"
              data-testid={`daylog-clock-${e.entry_id}`}
              data-state={focusState(f0.focus, { taskId: e.task_id, entryId: e.entry_id })}
              aria-pressed={sameFocus(f0.pinned, f)}
              onMouseEnter={() => f0.hover({ kind: 'task', taskId: e.task_id })}
              onMouseLeave={() => f0.hover(null)}
              onFocus={() => f0.hover({ kind: 'task', taskId: e.task_id })}
              onBlur={() => f0.hover(null)}
              onClick={(ev) => {
                ev.stopPropagation();
                f0.toggle(f);
              }}
            >
              <span className={`px-clk-sw px-ctone-${toneOf.get(e.task_id) ?? 'slate'}`} style={ctStyle(hexOfTask.get(e.task_id))} aria-hidden="true" />
              <span className="px-daylog-time px-num">{rangeOf(e)}</span>
              <span className="px-clk-main">
                <span className="px-daylog-title">{e.title || '(untitled)'}</span>
                <DayLogContext project={e.project} vision={e.vision} />
              </span>
              {e.minutes === null ? (
                <span className="px-daylog-mark px-daylog-mark--live" data-testid="daylog-running">
                  running
                </span>
              ) : (
                <>
                  {e.split && (
                    <span
                      className="px-daylog-mark"
                      data-testid="daylog-split"
                      title={tr('Overlapped with another task — shared time was split')}
                    >
                      split
                    </span>
                  )}
                  {!tool && <span className="px-daylog-dur px-num" data-testid="daylog-duration">{formatDayLogDuration(e.minutes)}</span>}
                </>
              )}
            </button>
            {tool}
            {e.edited && (
              <EditedAsterisk
                testId={`daylog-edited-${e.entry_id}`}
                onClick={
                  restoreHandler
                    ? () =>
                        setRestoreTarget({
                          entryId: e.entry_id,
                          startedAt: e.started_at,
                          endedAt: e.ended_at,
                          originalStartedAt: e.original_started_at ?? null,
                          originalEndedAt: e.original_ended_at ?? null,
                          timezone,
                          onRestore: () => restoreHandler(e.entry_id),
                        })
                    : undefined
                }
              />
            )}
          </li>
        );
      })}
      {truncated > 0 && (
        <li className="px-daylog-row px-daylog-more" data-testid="daylog-clock-more">
          +{truncated} more not shown
        </li>
      )}
    </ul>
  );
  const sessions = inline && open;

  return (
    <div className="px-daylog-sec" data-testid="daylog-clocked">
      <div className="px-daylog-lbl px-clk-head">
        <span>
          Clocked{' '}
          <span className="px-daylog-total px-num" data-testid="daylog-clocked-total">
            {formatDayLogDuration(totalMinutes)}
          </span>
        </span>
        <button
          type="button"
          className="px-btn px-clk-all"
          data-testid="daylog-clock-all"
          aria-pressed={inline ? open : undefined}
          onClick={() => {
            card.clear();
            setOpen((o) => !inline || !o);
          }}
        >
          <Ic name="list" /> {sessions ? tr('By task') : `All logs (${entries.length + truncated})`}
        </button>
      </div>

      <div className="px-clk-card">
        <DayBar
          segments={day.segments}
          ticks={ticks}
          now={now}
          focus={card.focus}
          testId="daylog-clock-bar"
          segTestId={(id) => `daylog-seg-${id}`}
          describe={describe}
          hexOfTask={hexOfTask}
          onHover={card.hover}
          onPick={card.toggle}
        />
        {sessions ? logList(card) : <ul className="px-clk-tasks">
          {day.tasks.map((t) => {
            const f: ClockFocus = { kind: 'task', taskId: t.taskId };
            return (
              <li key={t.taskId}>
                <button
                  type="button"
                  className="px-clk-task"
                  data-testid={`daylog-clock-task-${t.taskId}`}
                  data-state={focusState(card.focus, { taskId: t.taskId })}
                  aria-pressed={detail ? undefined : sameFocus(card.pinned, f)}
                  aria-haspopup={detail ? 'dialog' : undefined}
                  title={detail ? tr('Open task details') : undefined}
                  onMouseEnter={() => card.hover(f)}
                  onMouseLeave={() => card.hover(null)}
                  onFocus={() => card.hover(f)}
                  onBlur={() => card.hover(null)}
                  onClick={() => (detail ? detail.open(t.taskId) : card.toggle(f))}
                >
                  <span className={`px-clk-sw px-ctone-${t.tone}`} style={ctStyle(hexOfTask.get(t.taskId))} aria-hidden="true" />
                  <span className="px-clk-main">
                    <span className="px-daylog-title">{t.title || '(untitled)'}</span>
                    <DayLogContext project={t.project} vision={t.vision} />
                  </span>
                  <span className="px-clk-meta">
                    {t.sessions > 1 && <span className="px-clk-sessions">{t.sessions} sessions</span>}
                    {t.split && (
                      <span
                        className="px-daylog-mark"
                        data-testid="daylog-split"
                        title={tr('Overlapped with another task — shared time was split')}
                      >
                        split
                      </span>
                    )}
                    {t.running && (
                      <span className="px-daylog-mark px-daylog-mark--live" data-testid="daylog-running">
                        running
                      </span>
                    )}
                    <span className="px-daylog-dur px-num px-clk-total" data-testid="daylog-task-total">
                      {formatDayLogDuration(t.minutes)}
                      {t.edited && (
                        <span className="px-edited-mark px-edited-mark--static" data-testid="daylog-edited" title="Includes edited session(s)">
                          *
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>}
      </div>

      {/* always mounted, so closing can play the Modal's blur-out */}
      {!inline && createPortal(
          <Modal
            open={open}
            size="card"
            title={`Clocked · ${dayLabel(date)}`}
            subtitle={`${formatDayLogDuration(totalMinutes)} total · ${entries.length + truncated} session${entries.length + truncated === 1 ? '' : 's'} · ${day.tasks.length}${tr(' task' + (day.tasks.length === 1 ? '' : 's'))}${zones > 0 ? ` · ${zones} timezone change${zones === 1 ? '' : 's'}` : ''}`}
            onClose={close}
            actions={
              <button type="button" className="px-btn" data-testid="daylog-clock-close" onClick={close}>
                Close
              </button>
            }
          >
            {/* made only while open: closing, the Modal plays out what it last showed */}
            {!open ? null : (
            <div className="px-clk-pop" data-testid="daylog-clock-popup" onClick={pop.clear}>
              <p className="px-clk-hint px-muted">{tr('Hover a log to follow its task through the day · click one to single it out.')}</p>
              <div className="px-clk-pop-body">
                <DayBar
                  segments={day.segments}
                  ticks={ticks}
                  now={now}
                  focus={pop.focus}
                  tall
                  testId="daylog-clock-popup-bar"
                  segTestId={(id) => `daylog-popup-seg-${id}`}
                  describe={describe}
                  hexOfTask={hexOfTask}
                  onHover={pop.hover}
                  onPick={pop.toggle}
                />
                {logList(pop)}
              </div>
            </div>
            )}
          </Modal>,
          document.body,
        )}
      <RestoreLogModal target={restoreTarget} onClose={() => setRestoreTarget(null)} />
    </div>
  );
}
