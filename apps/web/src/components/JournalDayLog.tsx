/**
 * The open day's log on the Journal screen: its habits, what was scheduled, the time
 * clocked, breaks and what was finished. The same computed entries as the Agenda's
 * footer (`DayLogSection`), laid out for the sheet and with its actions in place:
 * tick a scheduled task, open any task, say how focused a session was.
 *
 * It follows the Journal's one filter (the button over the list) and says so; it has
 * no filter controls of its own.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';

import {
  asEpochMillis,
  bucketDate,
  filterDayLog,
  formatDayLogDuration,
  formatDayLogTime,
  isDayLogEmpty,
  type DayLogClockedEntry,
  type DayLogCompletedEntry,
  type DayLogEntries,
  type DayLogScheduledEntry,
} from '@prisms/core';
import { Ic, useBlockedTasks, useCommands, useNodeTree, usePrismsData, useTaskLoggedMinutes, useUserSettings, type CommandContext } from '@prisms/ui';

import { isJournalFilterActive, toDayLogFilter, useJournalFilter } from '../journal-filter';
import { tr } from '../terms';
import { useVisionHex } from '../vision-colour';
import { AnchorPop } from './AnchorPop';
import { ClockedSection } from './ClockedTimeline';
import { DayHabits } from './DayHabits';
import { DayLogContext } from './DayLogContext';
import { Door } from './Door';
import { filterLabel } from './JournalFilterMenu';
import { TaskOpenLink } from './TaskDetail';

const NO_VISION = 'var(--px-faint)';
/** How focused a session was, and the share of its time that counts. */
const FOCUS: readonly (readonly [number, string])[] = [
  [1, 'Focused'],
  [0.75, 'Mostly'],
  [0.5, 'Half of it'],
];

/** A session's length, as a button: how focused it was, or off the log. */
function SessionFocus({ entry, ctx, onToast }: { entry: DayLogClockedEntry; ctx: CommandContext; onToast: (message: ReactNode) => void }) {
  const commands = useCommands(ctx);
  const { mappedTimeEntries } = usePrismsData();
  const { focusFactorEnabled } = useUserSettings();
  const question = focusFactorEnabled ? 'How focused were you?' : 'This session';
  const tree = useNodeTree();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const factor = entry.focus_factor ?? 1;
  const minutes = entry.minutes ?? 0;
  const whole = factor > 0 ? minutes / factor : minutes;
  const close = () => {
    setOpen(false);
    setRemoving(false);
  };
  const setFocus = (f: number) => {
    close();
    if (f === factor) return;
    // a review that completed its task keeps saying so, as long as the task is still done
    const completed = mappedTimeEntries.find((e) => e.id === entry.entry_id)?.completed_session === true && !!tree.byId.get(entry.task_id)?.completed_at;
    void commands.review({ entryId: entry.entry_id, focusFactor: f, completedSession: completed });
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="px-jn-btn px-dl-dur"
        data-testid={`daylog-focus-${entry.entry_id}`}
        title={question}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {formatDayLogDuration(minutes)}
      </button>
      {open && (
        <AnchorPop anchor={anchor} onClose={close} width={230} label={question} className="px-pjf-pop px-jn-pop" testId="daylog-focus-pop">
          {removing ? (
            <div className="px-jn-ask">
              <p>Delete this session? Its time comes off the task.</p>
              <button
                type="button"
                className="px-jn-btn px-jn-btn--red"
                data-testid="daylog-session-delete-confirm"
                onClick={() => {
                  close();
                  void commands.deleteEntry(entry.entry_id);
                  onToast('Session deleted');
                }}
              >
                Delete
              </button>
              <button type="button" className="px-jn-btn" onClick={close}>Keep it</button>
            </div>
          ) : (
            <>
              {focusFactorEnabled && FOCUS.map(([f, name]) => (
                <button key={f} type="button" className="px-jn-opt" aria-pressed={f === factor} data-testid={`daylog-focus-set-${f}`} onClick={() => setFocus(f)}>
                  <span>{name}</span>
                  {f === factor ? <Ic name="check" /> : <small>counts {formatDayLogDuration(Math.round(whole * f))}</small>}
                </button>
              ))}
              {focusFactorEnabled && <hr />}
              <button type="button" className="px-jn-opt px-jn-opt--red" data-testid="daylog-session-delete" onClick={() => setRemoving(true)}>
                <Ic name="trash" />
                <span>Delete this session</span>
              </button>
            </>
          )}
        </AnchorPop>
      )}
    </>
  );
}

/** Something completed: when, its door (press to reopen), its name and where it belongs. */
export function CompletedRow({ entry: c, when, hex, onReopen }: { entry: DayLogCompletedEntry; when: string; hex: string | null; onReopen: () => void }) {
  return (
    <li className="px-dl-row" data-testid={`daylog-done-${c.task_id}`}>
      <span className="px-dl-time px-num">{when}</span>
      <button type="button" className="px-dl-check" data-testid={`daylog-reopen-${c.task_id}`} aria-pressed aria-label={`Reopen: ${c.title}`} title="Reopen" onClick={onReopen}>
        <Door share={1} hex={hex ?? NO_VISION} size={17} done />
      </button>
      <span className="px-dl-name">
        <TaskOpenLink taskId={c.task_id} className="px-dl-link" testId={`daylog-done-open-${c.task_id}`}>{c.title}</TaskOpenLink>
        {!c.planned && <span className="px-daylog-mark" data-testid="daylog-unplanned">unplanned</span>}
        {c.disposition === 'obsolete' && <span className="px-daylog-mark px-daylog-mark--descoped" data-testid="daylog-descoped">descoped</span>}
      </span>
      <DayLogContext project={c.project} vision={c.vision} />
    </li>
  );
}

export function JournalDayLog({
  entries,
  date,
  timezone,
  dayResetHour,
  ctx,
  onToast,
}: {
  entries: DayLogEntries | null;
  date: string;
  timezone: string;
  dayResetHour: number;
  ctx: CommandContext;
  onToast: (message: ReactNode) => void;
}) {
  const { filter } = useJournalFilter();
  const dayFilter = toDayLogFilter(filter);
  const narrowed = useMemo(
    () => filterDayLog(entries, { project_id: dayFilter.project_id, vision_id: dayFilter.vision_id }),
    [entries, dayFilter.project_id, dayFilter.vision_id],
  );
  const active = isJournalFilterActive({ ...filter, tag: null });
  const label = filterLabel({ ...filter, tag: null });
  const visionHex = useVisionHex();
  const tree = useNodeTree();
  const logged = useTaskLoggedMinutes();
  const commands = useCommands(ctx);
  // which tasks can't be finished yet; re-read as the day's facts change, not on a clock
  const now = useMemo(() => asEpochMillis(Date.now()), [entries]);
  const blockedTasks = useBlockedTasks(now);
  const blocked = useMemo(() => new Set(blockedTasks.map((b) => b.task.id)), [blockedTasks]);
  const today = bucketDate(now, dayResetHour, timezone);
  const at = (ts: string) => formatDayLogTime(ts, timezone);

  const { scheduled, clocked, completed, truncated } = narrowed ?? { scheduled: [], clocked: [], completed: [], truncated: undefined };
  const breaks = narrowed?.breaks ?? [];
  const share = (taskId: string): number => {
    const estimate = tree.byId.get(taskId)?.estimate_minutes ?? 0;
    return estimate > 0 ? Math.min(0.97, (logged.get(taskId) ?? 0) / estimate) : 0;
  };

  function mark(s: DayLogScheduledEntry): ReactNode {
    if (s.task_id === null) return <span className={`px-daylog-dot${s.blocks_others ? ' px-daylog-dot--blocked' : ''}`} role="img" aria-label={s.blocks_others ? 'blocked-off time' : 'timeblock'} />;
    const id = s.task_id;
    const hex = visionHex(s.vision?.id) ?? NO_VISION;
    // an unassigned one needs a project before it can be done, and a blocked one what it waits on
    const why = tree.byId.get(id)?.node_type === 'activity' ? tr('Give it a project first') : blocked.has(id) ? 'Blocked: finish what it waits on first' : null;
    return (
      <button
        type="button"
        className="px-dl-check"
        data-testid={`daylog-check-${s.block_id}`}
        aria-pressed={s.done}
        aria-label={`${s.done ? 'Reopen' : 'Mark done'}: ${s.title}`}
        title={!s.done && why ? why : s.done ? 'Reopen' : 'Mark done'}
        disabled={!s.done && why !== null}
        onClick={() => void (s.done ? commands.uncheck(id) : commands.checkOff(id, date === today ? { completedInBlockId: s.block_id } : undefined))}
      >
        <Door share={share(id)} hex={hex} size={17} done={s.done} />
      </button>
    );
  }

  return (
    <section className="px-dl" data-testid="daylog" aria-label="Day log">
      <header className="px-dl-h">
        <h2>Day log</h2>
        {active && <small data-testid="daylog-only">Only {label}</small>}
      </header>
      <DayHabits date={date} today={today} ctx={ctx} onToast={onToast} />

      {scheduled.length > 0 && (
        <div data-testid="daylog-scheduled">
          <h3>Scheduled</h3>
          <ul className="px-dl-list">
            {scheduled.map((s) => (
              <li key={s.block_id} className={`px-dl-row${s.done ? ' px-dl-row--done' : ''}`} data-testid={`daylog-sched-${s.block_id}`}>
                <span className="px-dl-time px-num">{s.all_day ? 'All day' : `${at(s.starts_at)}–${at(s.ends_at)}`}</span>
                {mark(s)}
                {s.task_id !== null ? (
                  <TaskOpenLink taskId={s.task_id} className="px-dl-name" testId={`daylog-sched-open-${s.block_id}`}>{s.title}</TaskOpenLink>
                ) : (
                  <span className="px-dl-name">{s.title}</span>
                )}
                {s.blocks_others ? <span className="px-daylog-ctx">Blocked time</span> : <DayLogContext project={s.project} vision={s.vision} />}
              </li>
            ))}
            {truncated && truncated.scheduled > 0 && <li className="px-dl-more" data-testid="daylog-sched-more">+{truncated.scheduled} more</li>}
          </ul>
        </div>
      )}

      {clocked.length > 0 && narrowed && (
        <ClockedSection
          key={date}
          inline
          entries={clocked}
          totalMinutes={narrowed.clocked_minutes}
          truncated={truncated?.clocked ?? 0}
          date={date}
          dayResetHour={dayResetHour}
          timezone={timezone}
          timezoneChanges={narrowed.timezone_changes ?? []}
          visionHex={visionHex}
          sessionTool={(e) => <SessionFocus entry={e} ctx={ctx} onToast={onToast} />}
        />
      )}

      {breaks.length > 0 && (
        <div data-testid="daylog-breaks">
          <h3>
            Breaks <small className="px-num" data-testid="daylog-breaks-total">{formatDayLogDuration(breaks.reduce((sum, b) => sum + b.minutes, 0))}</small>
          </h3>
          <ul className="px-dl-list">
            {breaks.map((b) => {
              const over = b.minutes - b.planned_minutes;
              return (
                <li key={b.break_id} className="px-dl-row" data-testid={`daylog-break-${b.break_id}`}>
                  <span className="px-dl-time px-num">{at(b.started_at)}–{at(b.ended_at)}</span>
                  <Ic name="coffee" />
                  <span className="px-dl-name">
                    Break
                    {over >= 1 && (
                      <span className="px-daylog-mark px-daylog-mark--over" data-testid="daylog-break-over">
                        {formatDayLogDuration(over)} over the {formatDayLogDuration(b.planned_minutes)} planned
                      </span>
                    )}
                  </span>
                  <span className="px-dl-time px-num">{formatDayLogDuration(b.minutes)}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {completed.length > 0 && (
        <div data-testid="daylog-completed">
          <h3>Completed</h3>
          <ul className="px-dl-list">
            {completed.map((c) => (
              <CompletedRow key={c.task_id} entry={c} when={at(c.completed_at)} hex={visionHex(c.vision?.id)} onReopen={() => void commands.uncheck(c.task_id)} />
            ))}
            {truncated && truncated.completed > 0 && <li className="px-dl-more" data-testid="daylog-done-more">+{truncated.completed} more</li>}
          </ul>
        </div>
      )}

      {(!narrowed || isDayLogEmpty(narrowed)) && (
        <p className="px-dl-none" data-testid={active ? 'daylog-filter-empty' : 'daylog-empty'}>
          {active ? `Nothing on this day for ${label}.` : date > today ? 'Nothing planned for this day yet.' : 'Nothing recorded for this day.'}
        </p>
      )}
    </section>
  );
}
