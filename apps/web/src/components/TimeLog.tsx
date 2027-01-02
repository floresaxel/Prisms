/**
 * Task details › time log: every session clocked on the task, newest first. It
 * opens right under the "… logged" note beside the duration; clicking that note
 * again closes it.
 *
 * Each row is the day it started, its start and end as wall times in the user's
 * timezone — text fields written the way Settings › Clock says (9:10 PM or
 * 21:10), like the session review's clock-out — and how long it ran. A field
 * saves when it loses focus (Enter too) through `timer.adjust`; ↑/↓ move it a
 * minute, Escape puts the stored time back. A start moves within the day the
 * session started; an end at or before the start means the next day (it ran past
 * midnight). A running session can move its start only — its end comes from
 * clocking out. A closed session can be deleted (`timer.delete`), after a
 * confirm in the row.
 *
 * Times are checked here before anything is sent, with the server's own rules
 * (`logEditError`), so a bad one is named in the row instead of being refused.
 *
 * Testids: td-timelog, td-timelog-list, td-log-<entryId>, td-log-day-<entryId>,
 * td-log-start-<entryId>, td-log-end-<entryId>, td-log-running-<entryId>,
 * td-log-dur-<entryId>, td-log-del-<entryId>, td-log-del-confirm-<entryId>,
 * td-log-error-<entryId>.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { isoToEpochMillis } from '@prisms/core';
import { Ic, useTaskTimeEntries, type PrismsCommands, type TaskTimeEntry } from '@prisms/ui';

import { formatClock, parseClockText, shiftClock, useClockFormatPref } from '../clock-format';
import { formatMinutes } from '../format';
import { clockTimeOf, crossesMidnight, endAfterStart, logEditError, startFromClockTime } from '../time-log-edit';
import { EditedAsterisk, RestoreLogModal, type RestoreTarget } from './RestoreLogModal';
import { RunMark } from './RunMark';
import { useScrollFade } from './useScrollFade';
import { tr } from '../terms';

type Run = (write: () => Promise<void>) => Promise<void>;

/** "Mon, Dec 7" — the day a session started, in the user's timezone. */
function dayLabel(ms: number, tz: string): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(ms);
}

export function TimeLogSection({ taskId, timezone, commands, run }: { taskId: string; timezone: string; commands: PrismsCommands; run: Run }) {
  const entries = useTaskTimeEntries(taskId);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  return (
    <div className="px-td-logbox" role="group" aria-label="Time log" data-testid="td-timelog">
      {entries.length === 0 ? (
        <p className="px-td-hint">Nothing logged yet.</p>
      ) : (
        <LogList>
          {entries.map((e) => (
            <LogRow
              key={e.id}
              entry={e}
              timezone={timezone}
              commands={commands}
              run={run}
              onRequestRestore={() =>
                setRestoreTarget({
                  entryId: e.id,
                  startedAt: e.started_at,
                  endedAt: e.ended_at,
                  originalStartedAt: e.original_started_at ?? null,
                  originalEndedAt: e.original_ended_at ?? null,
                  timezone,
                  onRestore: () => run(() => commands.restoreEntry(e.id)),
                })
              }
            />
          ))}
        </LogList>
      )}
      <RestoreLogModal target={restoreTarget} onClose={() => setRestoreTarget(null)} />
    </div>
  );
}

/** The sessions: a long list scrolls in place, fading at the end with more behind it. */
function LogList({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const list = useScrollFade<HTMLUListElement>(32, host);
  return (
    <div ref={host} className="px-td-fade">
      <ul ref={list} className="px-td-fade-in px-td-log" data-testid="td-timelog-list">
        {children}
      </ul>
    </div>
  );
}

/** One session's row. Also what Review › Timeline opens under a picked session. */
export function LogRow({
  entry,
  timezone,
  commands,
  run,
  onRequestRestore,
}: {
  entry: TaskTimeEntry;
  timezone: string;
  commands: Pick<PrismsCommands, 'adjustEntry' | 'deleteEntry'>;
  run: Run;
  onRequestRestore: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const startMs = isoToEpochMillis(entry.started_at);
  const endMs = entry.ended_at === null ? null : isoToEpochMillis(entry.ended_at);
  const running = endMs === null;
  // closed sessions show counted minutes (split-credited × focus_factor) so rows sum to the task's total;
  // a running session's length is as of this render (the card draws again each minute)
  const minutes = entry.countedMinutes !== null ? Math.round(entry.countedMinutes) : Math.max(0, Math.round((Date.now() - startMs) / 60_000));
  const id = entry.id;

  function save(change: { startMs?: number; endMs?: number }) {
    const s = change.startMs ?? startMs;
    const e = change.endMs ?? endMs;
    const problem = logEditError(s, e, Date.now());
    setError(problem);
    if (problem) return false;
    void run(() =>
      commands.adjustEntry(id, {
        ...(change.startMs !== undefined ? { startedAt: new Date(change.startMs).toISOString() } : {}),
        ...(change.endMs !== undefined ? { endedAt: new Date(change.endMs).toISOString() } : {}),
      }),
    );
    return true;
  }

  return (
    <li className={`px-td-log-row${running ? ' px-td-log-row--running' : ''}`} data-testid={`td-log-${id}`}>
      <span className="px-td-log-day" data-testid={`td-log-day-${id}`}>{dayLabel(startMs, timezone)}</span>
      <ClockField
        testId={`td-log-start-${id}`}
        label="Session start"
        stored={clockTimeOf(startMs, timezone)}
        onCommit={(hhmm) => {
          const next = startFromClockTime(startMs, hhmm, timezone);
          return next === null ? false : next === startMs || save({ startMs: next });
        }}
        onRevert={() => setError(null)}
      />
      <span className="px-td-log-dash" aria-hidden="true">–</span>
      {endMs === null ? (
        <span className="px-td-log-running" data-testid={`td-log-running-${id}`}>
          <RunMark tone="blue" size={10} shape="pentagon" wave={false} />
          running
        </span>
      ) : (
        <ClockField
          testId={`td-log-end-${id}`}
          label="Session end"
          stored={clockTimeOf(endMs, timezone)}
          onCommit={(hhmm) => {
            const next = endAfterStart(startMs, hhmm, timezone);
            return next === null ? false : next === endMs || save({ endMs: next });
          }}
          onRevert={() => setError(null)}
        />
      )}
      {endMs !== null && crossesMidnight(startMs, endMs, timezone) &&<span className="px-sr-nextday" title="The session ran past midnight">+1 day</span>}
      {confirming ? (
        <span className="px-td-log-confirm">
          <button
            type="button"
            className="px-btn px-btn--sm px-btn--danger"
            data-testid={`td-log-del-confirm-${id}`}
            onClick={() => {
              setConfirming(false);
              void run(() => commands.deleteEntry(id));
            }}
          >
            Delete
          </button>
          <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirming(false)}>Keep</button>
        </span>
      ) : (
        <>
          <span className="px-td-log-dur px-num" data-testid={`td-log-dur-${id}`}>
            {/* the marks read before the length on screen (theme.css), after it to a screen reader */}
            <span className="px-td-log-min">{formatMinutes(minutes)}</span>
            {entry.edited && <EditedAsterisk testId={`td-log-edited-${id}`} onClick={onRequestRestore} />}
            {entry.split && (
              <span
                className="px-daylog-mark"
                data-testid={`td-log-split-${id}`}
                title={tr('Overlapped with another task — shared time was split')}
              >
                split
              </span>
            )}
            {entry.focus_factor !== null && entry.focus_factor !== 1 && <span className="px-td-log-focus" title="Focus multiple">×{entry.focus_factor}</span>}
          </span>
          <span className="px-td-log-acts">
            <button
              type="button"
              className="px-td-ib px-td-ib--danger"
              aria-label="Delete this session"
              title={running ? 'Clock out first to delete this session' : 'Delete this session'}
              data-testid={`td-log-del-${id}`}
              disabled={running}
              onClick={() => setConfirming(true)}
            >
              <Ic name="trash" />
            </button>
          </span>
        </>
      )}
      {error && <span className="px-td-log-error" role="alert" data-testid={`td-log-error-${id}`}>{error}</span>}
    </li>
  );
}

/**
 * One wall-time field: shows `stored` in the Clock setting's style, reads either
 * style back, saves on blur / Enter. `onCommit` returns false when the time was
 * refused — the typed text then stays (marked) so it can be fixed.
 */
function ClockField({ testId, label, stored, onCommit, onRevert }: { testId: string; label: string; stored: string; onCommit: (hhmm: string) => boolean; onRevert: () => void }) {
  const clock = useClockFormatPref();
  const [text, setText] = useState(() => formatClock(stored, clock));
  const [refused, setRefused] = useState(false);
  const focused = useRef(false);
  // the stored time or the Clock setting changed (a save landed, another device): follow it unless mid-edit
  useEffect(() => {
    if (!focused.current) {
      setText(formatClock(stored, clock));
      setRefused(false);
    }
  }, [stored, clock]);

  // a bare "9:10" in a 12-hour field keeps the half of the day the stored time is in
  const parsed = parseClockText(text, clock === '12h' ? Number(stored.slice(0, 2)) >= 12 : undefined);
  const draft = parsed ?? stored;
  const bad = parsed === null || refused;

  function commit() {
    if (parsed === null) return;
    setText(formatClock(parsed, clock));
    if (parsed === stored) {
      setRefused(false);
      return;
    }
    setRefused(!onCommit(parsed));
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      className={`px-sr-end px-sr-end--${clock}${draft !== stored ? ' px-sr-end--changed' : ''}${bad ? ' px-sr-end--bad' : ''}`}
      aria-label={label}
      aria-invalid={bad}
      title={`${label} — ↑/↓ move it a minute`}
      data-testid={testId}
      value={text}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        setText(e.target.value);
        setRefused(false);
      }}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && text !== formatClock(stored, clock)) {
          // put the stored time back; the card stays open
          e.preventDefault();
          e.stopPropagation();
          setText(formatClock(stored, clock));
          setRefused(false);
          onRevert();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          setText(formatClock(shiftClock(draft, e.key === 'ArrowUp' ? 1 : -1), clock));
          setRefused(false);
        }
      }}
    />
  );
}
