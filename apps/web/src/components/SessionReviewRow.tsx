/**
 * A session closed with "Review later" as a regular review item on the Review
 * tab: the task with when it started and for how long under it, then — in a
 * tight 2×2 block on the right, about a third of the row — the focus multiple
 * (counting at 1.0 until then) beside what it counts, and under it the clock-out
 * time beside Clear, which saves them (a changed clock-out through
 * `timer.adjust`, the multiple through `timer.review`) and so takes the item off
 * the list. Changing either does NOT clear the item: both are kept in the row
 * until Clear, so the review can be taken a step at a time.
 *
 * The clock-out is edited as a wall time in the user's timezone, written the
 * way the Settings › Clock choice says (9:10 PM or 21:10) — a text field rather
 * than `<input type="time">`, which only ever follows the browser's language. It
 * reads either style back; ↑/↓ move it a minute, and the ▲/▼ beside it by 5% of
 * the session. A time at or before the clock-in means the next day (the session
 * ran past midnight) — unless that is still to come, when it reads as an end
 * before the start. A problem with it shows right under the field, which goes
 * light yellow.
 *
 * Testids: session-review-<entryId>, sr-end-<entryId>, sr-end-up-<entryId>,
 * sr-end-down-<entryId>, sr-logged-<entryId>,
 * sr-focus-<entryId>, sr-up-<entryId>, sr-down-<entryId>, sr-counted-<entryId>,
 * sr-clear-<entryId>, sr-error-<entryId>, sr-open-<entryId> (the task's name:
 * opens its details card), sr-when-<entryId> (when it started).
 */
import { useEffect, useState } from 'react';

import { isoToEpochMillis } from '@prisms/core';
import { Ic, useCommands, type CommandContext, type LoggedSession } from '@prisms/ui';

import { formatClock, hourOptions, parseClockText, shiftClock, useClockFormatPref, type ClockFormat } from '../clock-format';
import { focusText, parseFocus, stepFocus } from '../focus-factor';
import { formatMinutes } from '../format';
import { clockEndError, endFromClockTime, endStepMinutes, stepEnd, toLocalInput } from '../long-session-edit';
import { FocusStepper } from './FocusStepper';
import { EditedAsterisk, RestoreLogModal, type RestoreTarget } from './RestoreLogModal';
import { TaskOpenLink } from './TaskDetail';

/** "Mon, Dec 7, 6:45 PM" / "Mon, Dec 7, 18:45" — when a session started, in the user's timezone. */
function sessionStamp(iso: string, tz: string, format: ClockFormat): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', ...hourOptions(format) }).format(isoToEpochMillis(iso));
}

/** "HH:MM" (24 h) of an instant in `tz`. */
const clockTime = (ms: number, tz: string): string => toLocalInput(ms, tz).slice(11, 16);

export function SessionReviewRow({ s, timezone, ctx }: { s: LoggedSession; timezone: string; ctx: CommandContext }) {
  const commands = useCommands(ctx);
  const clock = useClockFormatPref();
  // a never-reviewed session counts as 1.0 until a multiple is set
  const [value, setValue] = useState(1.0);
  const [draft, setDraft] = useState(focusText(1.0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  const shown = parseFocus(draft) ?? value;

  // ── the clock-out time, kept in the row until Clear ──
  const startMs = isoToEpochMillis(s.entry.started_at);
  const storedEndMs = s.entry.ended_at ? isoToEpochMillis(s.entry.ended_at) : startMs + s.minutes * 60_000;
  const storedEnd = clockTime(storedEndMs, timezone);
  const [endText, setEndText] = useState(() => formatClock(storedEnd, clock));
  // a bare "9:10" in a 12-hour field keeps the half of the day the recorded time is in
  const parsedEnd = parseClockText(endText, clock === '12h' ? Number(storedEnd.slice(0, 2)) >= 12 : undefined);
  const endDraft = parsedEnd ?? storedEnd;
  const endMs = endFromClockTime(startMs, endDraft, timezone);
  const endProblem =
    parsedEnd === null
      ? `“${endText.trim()}” isn’t a time — type it like ${formatClock('21:10', clock)}.`
      : endDraft === storedEnd
        ? null
        : clockEndError(endMs, startMs, Date.now(), timezone);
  const endChanged = endDraft !== storedEnd && endProblem === null && endMs !== null;
  // what the row counts with: the edited end once it is a valid one (re-splitting against concurrent tasks)
  const edited = endChanged
    ? (s.splitAtEnd ? s.splitAtEnd(new Date(endMs!).toISOString()) : { minutes: Math.round((endMs! - startMs) / 60_000), split: s.split })
    : { minutes: s.minutes, split: s.split };
  const minutes = edited.minutes;
  const isSplit = edited.split;
  const nextDay = endChanged && toLocalInput(endMs!, timezone).slice(0, 10) !== toLocalInput(startMs, timezone).slice(0, 10);

  // the ▲/▼ beside the clock-out move it by 5% of the session as recorded (a fixed step);
  // from the edited end while it is a valid one, else from the recorded end
  const stepMin = endStepMinutes(storedEndMs - startMs);
  const stepFrom = endChanged ? endMs! : storedEndMs;
  const nowMs = Date.now();
  const canEndLater = stepEnd(stepFrom, startMs, nowMs, stepMin, 1) !== null;
  const canEndEarlier = stepEnd(stepFrom, startMs, nowMs, stepMin, -1) !== null;
  function stepClockOut(dir: 1 | -1) {
    const next = stepEnd(stepFrom, startMs, Date.now(), stepMin, dir);
    if (next !== null) setEndText(formatClock(clockTime(next, timezone), clock));
  }

  // the Clock setting changed: rewrite the field in the new style (what it says stays the same time)
  useEffect(() => {
    setEndText((t) => {
      const p = parseClockText(t);
      return p === null ? t : formatClock(p, clock);
    });
  }, [clock]);

  function commit() {
    const v = parseFocus(draft);
    if (v === undefined) {
      setDraft(focusText(value)); // junk puts the last good value back
      return;
    }
    setValue(v);
    setDraft(focusText(v));
  }

  function step(dir: 1 | -1) {
    // from what is SHOWN, not the last committed value: a quick second press lands first
    const next = stepFocus(shown, dir);
    setValue(next);
    setDraft(focusText(next));
  }

  async function clear() {
    if (endProblem) return;
    setBusy(true);
    setError(null);
    try {
      if (endChanged) await commands.adjustEntryEnd(s.entry.id, new Date(endMs!).toISOString());
      // saving ANY multiple (1.0 included) marks the session reviewed; the task's own
      // "finished" state is left as it is (a review here does not complete anything)
      await commands.review({ entryId: s.entry.id, focusFactor: shown, completedSession: s.entry.completed_session === true && s.taskDone });
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : 'Could not clear this review.');
    }
  }

  const shownError = endProblem ?? error;

  return (
    <li className="px-trow px-cl-row" data-testid={`session-review-${s.entry.id}`}>
      <span className="px-sev px-sev--info" title="info">
        <Ic name="clock" />
      </span>
      <div className="px-t-main">
        <div className="px-t-title">
          <TaskOpenLink taskId={s.entry.task_id} testId={`sr-open-${s.entry.id}`}>
            {s.taskTitle}
          </TaskOpenLink>
        </div>
        <div className="px-t-meta">
          <span className="px-sr-kind">Session review</span>
          <span data-testid={`sr-when-${s.entry.id}`}>Started {sessionStamp(s.entry.started_at, timezone, clock)}</span>
          <span
            data-testid={`sr-logged-${s.entry.id}`}
            title={isSplit ? 'Overlapped with another task — shared time was split' : undefined}
          >
            {formatMinutes(minutes)} logged{isSplit ? ' (split)' : ''}
            {s.edited && (
              <EditedAsterisk
                testId={`sr-edited-${s.entry.id}`}
                onClick={() =>
                  setRestoreTarget({
                    entryId: s.entry.id,
                    startedAt: s.entry.started_at,
                    endedAt: s.entry.ended_at,
                    originalStartedAt: s.entry.original_started_at ?? null,
                    originalEndedAt: s.entry.original_ended_at ?? null,
                    timezone,
                    onRestore: () => commands.restoreEntry(s.entry.id),
                  })
                }
              />
            )}
          </span>
        </div>
      </div>
      {/* what to set, in a tight 2×2: the multiple and what it counts, the clock-out time and Clear */}
      <div className="px-sr-adjust">
        <FocusStepper
          prefix="sr"
          id={s.entry.id}
          label={`Focus multiple for ${s.taskTitle}`}
          draft={draft}
          setDraft={setDraft}
          shown={shown}
          stored={value}
          onStep={step}
          onCommit={commit}
        />
        <span className="px-sr-counted px-num" data-testid={`sr-counted-${s.entry.id}`} title="Logged time × focus multiple">
          {formatMinutes(minutes * shown)} counted
        </span>
        <span className="px-sr-out">
          <span className="px-sr-out-lbl" aria-hidden="true">clocked out</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            className={`px-sr-end px-sr-end--${clock}${endDraft !== storedEnd || parsedEnd === null ? ' px-sr-end--changed' : ''}${endProblem !== null ? ' px-sr-end--error' : ''}`}
            aria-label={`Clock-out time for ${s.taskTitle}`}
            aria-invalid={endProblem !== null}
            aria-describedby={shownError ? `sr-error-${s.entry.id}` : undefined}
            title="When you clocked out — change it if you stopped earlier or later (↑/↓ move it a minute)"
            data-testid={`sr-end-${s.entry.id}`}
            value={endText}
            onChange={(e) => setEndText(e.target.value)}
            onBlur={() => {
              if (parsedEnd !== null) setEndText(formatClock(parsedEnd, clock));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && endText !== formatClock(storedEnd, clock)) {
                e.preventDefault();
                e.stopPropagation();
                setEndText(formatClock(storedEnd, clock));
              } else if (e.key === 'Enter' && parsedEnd !== null) {
                setEndText(formatClock(parsedEnd, clock));
              } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                setEndText(formatClock(shiftClock(endDraft, e.key === 'ArrowUp' ? 1 : -1), clock));
              }
            }}
          />
          <span className="px-td-spin">
            <button type="button" tabIndex={-1} aria-label={`Clock out ${stepMin} min later (5% of the session)`} title={`${stepMin} min later`} data-testid={`sr-end-up-${s.entry.id}`} disabled={!canEndLater} onClick={() => stepClockOut(1)}>
              <Ic name="chevd" />
            </button>
            <button type="button" tabIndex={-1} aria-label={`Clock out ${stepMin} min earlier (5% of the session)`} title={`${stepMin} min earlier`} data-testid={`sr-end-down-${s.entry.id}`} disabled={!canEndEarlier} onClick={() => stepClockOut(-1)}>
              <Ic name="chevd" />
            </button>
          </span>
          {nextDay && <span className="px-sr-nextday" title="The session ran past midnight">+1 day</span>}
        </span>
        <button className="px-btn px-btn--sm px-btn--primary px-sr-clear" data-testid={`sr-clear-${s.entry.id}`} disabled={busy || endProblem !== null} onClick={() => void clear()}>
          Clear
        </button>
        {shownError && (
          <div className="px-sr-error" role="alert" id={`sr-error-${s.entry.id}`} data-testid={`sr-error-${s.entry.id}`}>
            {shownError}
          </div>
        )}
      </div>
      <RestoreLogModal target={restoreTarget} onClose={() => setRestoreTarget(null)} />
    </li>
  );
}
