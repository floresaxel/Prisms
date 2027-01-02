/**
 * One task on My Day: a single line, and what opens under it.
 *
 * The line is a check, the title, a word about it (its project; what it waits on; how
 * many it holds up), what it still takes (with no estimate, what has gone into it), and when: its hour today, or how late it is.
 * Pointing at it brings out Start, Tomorrow (or Today) and the pin. A press opens the task
 * under its own line: note, steps, and everything it is planned with; a press on the
 * opened card's empty space folds it again (useFoldOnEmpty). It also drags onto the hours
 * (useHoursDrag).
 *
 * Rows are `li.px-trow`, so they leave, enter and check off with the app's own
 * animations (row-exit.ts).
 *
 * Testids: myday-row-<id> (myday-done-<id>), check-<id>, title-<id>, clock-in-<id>
 * (force-clock-in-<id> on a blocked one), day-tomorrow-<id>, day-today-<id>, pin-<id>,
 * day-left-<id>, day-when-<id>; opened: task-open-<id>, day-note-<id>, day-project-<id>,
 * day-due-<id>, day-time-<id>, day-takes-<id>, day-delete-<id>, day-start-<id>.
 */
import { memo, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

import { MAX_DESCRIPTION_LENGTH, type IsoDate, type TaskStep } from '@prisms/core';
import { Ic, type DoneTodayItem } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { useDueDateFormatPref } from '../due-date-format';
import { isUniversallyPinned } from '../myday-lists';
import { clockText, isPooled, type DayClock, type DayTask, type Span } from '../myday-page';
import type { ProjectPickGroup } from '../project-pick-groups';
import { dueWord, shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import { CheckFace } from './CheckFace';
import { InboxCheck } from './CompleteInbox';
import { lateText } from './DayAsk';
import { TimePop } from './DayHours';
import { DetailsMark } from './DetailsMark';
import { InboxDelete } from './InboxDelete';
import { PinButton } from './PinButton';
import { ProjectPicker } from './ProjectPicker';
import { SlideOpen } from './SlideOpen';
import { SubstepPanel } from './Substeps';
import { EditableTitle } from './TaskDetail';
import { DayPop, DurationPop } from './TaskPlanPops';
import type { DayActions } from './useDayActions';
import { useFoldOnEmpty } from './useFoldOnEmpty';
import { UnfocusedTag } from './UnfocusedTag';
import type { NewProjectApi } from './useNewProject';
import { AutomatedMark } from './Why';

export interface DayLineProps {
  t: DayTask;
  /** The word after the title. */
  note: string;
  /** Today's list says at what hour; the others, which day. */
  byHour: boolean;
  open: boolean;
  /** Picked with the arrow keys. */
  picked: boolean;
  steps: readonly TaskStep[];
  /** Why nothing can be started now, or null. */
  lock: string | null;
  clock: DayClock;
  format: ClockFormat;
  /** Taken hours, off in the time menu. Only the open row gets the live ones. */
  taken: readonly Span[];
  /** The minute it is, for the same menu. */
  at: number;
  pickGroups: readonly ProjectPickGroup[];
  newProject: NewProjectApi | undefined;
  act: DayActions;
  onGrab: (e: ReactPointerEvent<HTMLElement>, taskId: string) => void;
}

const sameSpan = (a: DayTask['span'], b: DayTask['span']): boolean => a === b || (a !== null && b !== null && a.id === b.id && a.from === b.from && a.to === b.to && a.anchored === b.anchored);

/** The task looks the same: it is worked out again each minute, and most of the rows have not changed. */
function sameTask(a: DayTask, b: DayTask): boolean {
  return (
    a === b ||
    (a.task === b.task && a.projectTitle === b.projectTitle && a.blocked === b.blocked && a.blockedBy === b.blockedBy && a.today === b.today && a.late === b.late && a.pinned === b.pinned &&
      Math.round(a.logged) === Math.round(b.logged) && a.item?.committedBlockId === b.item?.committedBlockId && a.spans.length === b.spans.length && sameSpan(a.span, b.span) && sameSpan(a.slot, b.slot) && a.focus?.session.block.title === b.focus?.session.block.title && isPooled(a) === isPooled(b) && a.allDay?.id === b.allDay?.id)
  );
}

/** Why the task itself can't be started, or null. */
const noStart = (t: DayTask): string | null => (t.capture ? tr('Assign it to a project first') : null);

export const DayLine = memo(
  function DayLine(p: DayLineProps) {
    const { t, act, open, clock, format, lock } = p;
    const { task } = t;
    const dates = useDueDateFormatPref();
    const row = useRef<HTMLLIElement>(null);
    const why = noStart(t) ?? lock;
    const timed = p.byHour && t.slot !== null;
    /** At its focus session's hour: the time is shared, so what it takes is its own estimate. */
    const pooled = isPooled(t);
    // with an hour of its own today, what it takes is the block's length, as drawn beside it
    const left = (timed && !pooled) || t.left === null ? (t.span ? t.span.to - t.span.from : null) : t.left;
    const when = timed
      ? clockText(clock, t.slot!.from, format)
      : t.late > 0
        ? lateText(t.late)
        : task.due_date === null || (p.byHour && task.due_date === clock.date)
          ? ''
          : dueWord(task.due_date, clock.date, dates);

    // opened from the keyboard, the title turns into the one that renames: the focus stays on it
    const byKey = useRef(false);
    useEffect(() => {
      if (!byKey.current) return;
      byKey.current = false;
      row.current?.querySelector<HTMLElement>(`[data-testid="title-${task.id}"]`)?.focus({ preventScroll: true });
    }, [open, task.id]);
    // picked with the arrow keys: brought into view
    useEffect(() => {
      if (p.picked) row.current?.scrollIntoView?.({ block: 'nearest' });
    }, [p.picked]);

    const foldOnEmpty = useFoldOnEmpty(row, open, () => act.toggle(task.id));
    const onClick = (e: MouseEvent<HTMLDivElement>) => {
      if (open) return; // the whole card decides then
      const at = e.target;
      // (a menu opened from the line is drawn on the page, but its clicks still arrive here)
      if (!(at instanceof Element) || !e.currentTarget.contains(at)) return;
      const control = at.closest('button, a, input, textarea, select, [role="button"]');
      if (control && !control.hasAttribute('data-row-title')) return;
      byKey.current = control !== null && e.detail === 0; // Enter or Space on the title
      act.toggle(task.id);
    };
    const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
      if (e.key !== 'Escape' || !open || e.defaultPrevented) return;
      // not while something over the row takes it first: a dialog, or its "Delete?"
      if (document.querySelector('[aria-modal="true"]') || row.current?.querySelector('.px-xpop')) return;
      byKey.current = true;
      act.toggle(task.id);
    };

    const cls = `px-trow px-dy-row${open ? ' px-dy-row--open' : ''}${t.blocked ? ' px-dy-row--blocked' : ''}${p.picked ? ' px-dy-row--picked' : ''}`;
    return (
      <li ref={row} className={cls} data-testid={`myday-row-${task.id}`} data-flip-id={task.id} data-day-task={task.id} data-project={t.projectId ?? ''} onClick={foldOnEmpty} onKeyDown={onKeyDown}>
        <div className="px-dy-line" onClick={onClick} onPointerDown={t.span?.anchored ? undefined : (e) => p.onGrab(e, task.id)}>
          {t.capture ? (
            <InboxCheck activity={task} onComplete={() => act.check(t)} testId={`check-${task.id}`} />
          ) : (
            <button type="button" className="px-ckb" data-testid={`check-${task.id}`} aria-label="check off" disabled={t.blocked} title={t.blocked ? 'Finish what it waits on first' : undefined} onClick={() => act.check(t)}><CheckFace /></button>
          )}
          <span className="px-dy-tt px-t-title">
            {open ? (
              <EditableTitle node={task} commands={act.commands} />
            ) : (
              <>
                <button type="button" className="px-dy-title" data-row-title data-testid={`title-${task.id}`} aria-expanded={false}>{task.title}</button>
                <DetailsMark node={task} />
              </>
            )}
            <AutomatedMark row={task} testId={`why-task-${task.id}`} />
            {t.pinned && <span className="px-t-pinned" title="Pinned to the top"><Ic name={isUniversallyPinned(task) ? 'pinned' : 'pin'} /></span>}
            <span className="px-dy-tag" data-testid={`day-tag-${task.id}`}>{p.note}</span>
          </span>
          <span className="px-dy-tools">
            <button
              type="button"
              className="px-dy-tb"
              data-testid={t.blocked ? `force-clock-in-${task.id}` : `clock-in-${task.id}`}
              disabled={why !== null}
              title={why ?? (t.blocked ? 'Start it although it waits on something' : undefined)}
              onClick={() => act.start(t)}
            >
              {!t.blocked && <Ic name="play" className="px-ic px-ic--solid" />}
              {t.blocked ? 'Start anyway' : 'Start'}
            </button>
            {t.today ? (
              <button type="button" className="px-dy-tb" data-testid={`day-tomorrow-${task.id}`} onClick={() => act.tomorrow(t)}>Tomorrow</button>
            ) : (
              <button type="button" className="px-dy-tb" data-testid={`day-today-${task.id}`} onClick={() => act.today(t)}>Today</button>
            )}
            <PinButton id={task.id} pinned={t.pinned} universal={isUniversallyPinned(task)} onToggle={() => act.pin(t)} />
          </span>
          <span className="px-dy-left" data-testid={`day-left-${task.id}`} title={t.logged >= 1 ? `${shortMinutes(t.logged)} logged${task.estimate_minutes ? ` of ${shortMinutes(task.estimate_minutes)}` : ''}` : undefined}>
            {left !== null ? shortMinutes(left) : t.logged >= 1 ? `${shortMinutes(t.logged)} in` : ''}
          </span>
          <span className={`px-dy-when${timed ? ' px-dy-when--hour' : t.late > 0 ? ' px-dy-late' : ''}`} data-testid={`day-when-${task.id}`} title={timed && pooled ? `In “${t.focus!.session.block.title}”` : undefined}>{timed && pooled && <Ic name="target" />}{when}</span>
        </div>
        <SlideOpen open={open} className="px-dy-slide">
          <Opened {...p} why={why} />
        </SlideOpen>
      </li>
    );
  },
  (a, b) => {
    // `at` and `taken` move every minute: they matter to the open row alone
    const keys = Object.keys(b) as (keyof DayLineProps)[];
    return keys.every((k) => (k === 't' ? sameTask(a.t, b.t) : (k === 'at' || k === 'taken') && !b.open ? true : Object.is(a[k], b[k])));
  },
);

/** The task's note, as plain text. Saved as it is left; Escape puts back what was there. */
function Note({ t, act }: { t: DayTask; act: DayActions }) {
  const [draft, setDraft] = useState<string | null>(null);
  const reverted = useRef(false);
  return (
    <textarea
      className="px-dy-note"
      data-testid={`day-note-${t.id}`}
      aria-label="Note"
      placeholder="Add a note"
      rows={1}
      maxLength={MAX_DESCRIPTION_LENGTH}
      value={draft ?? t.task.description}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && !reverted.current && draft.trimEnd() !== t.task.description) act.note(t, draft.trimEnd());
        reverted.current = false;
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        reverted.current = true;
        e.currentTarget.blur();
      }}
    />
  );
}

/** No time in the menu is the one a pooled task has: its session's own hour can be picked for it too. */
const POOLED = -1;

/** What opens under a line: its note and steps, then everything a task is planned with. */
function Opened({ t, act, clock, format, taken, at, steps, why, pickGroups, newProject }: DayLineProps & { why: string | null }) {
  const { task } = t;
  const dates = useDueDateFormatPref();
  const [pop, setPop] = useState<'day' | 'time' | 'takes' | null>(null);
  const day = useRef<HTMLButtonElement>(null);
  const time = useRef<HTMLButtonElement>(null);
  const takes = useRef<HTMLButtonElement>(null);
  const flip = (which: typeof pop) => setPop(pop === which ? null : which);
  const next = Math.ceil(at / 15) * 15;
  const pooled = isPooled(t);
  const close = () => setPop(null);
  const plan = (date: IsoDate | null) => act.plan(t, date);
  return (
    <div className="px-dy-open" data-testid={`task-open-${task.id}`} data-no-drag>
      <Note t={t} act={act} />
      {!t.capture && <SubstepPanel taskId={task.id} steps={steps} commands={act.commands} />}
      <div className="px-dy-ctl">
        {task.habit_id === null && (
          <ProjectPicker groups={pickGroups} value={t.capture ? '' : (task.parent_id ?? '')} placeholder={tr('Assign to a project')} onChange={(id) => id !== '' && act.assign(task, id)} testId={`day-project-${task.id}`} ariaLabel={tr('Project')} newProject={newProject} />
        )}
        <button ref={day} type="button" className={`px-dy-tb${t.late > 0 ? ' px-dy-late' : ''}`} data-testid={`day-due-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'day'} onClick={() => flip('day')}>
          <Ic name="cal" />
          {task.due_date === null ? 'No date' : t.late > 0 ? lateText(t.late) : `Due ${dueWord(task.due_date, clock.date, dates).replace('Today', 'today').replace('Tomorrow', 'tomorrow')}`}
        </button>
        <button ref={time} type="button" className="px-dy-tb" data-testid={`day-time-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'time'} disabled={!pooled && t.span?.anchored} title={pooled ? `In ${t.focus!.session.block.title}. Another time takes it out` : t.span?.anchored ? tr('Fixed on the Agenda') : undefined} onClick={() => flip('time')}>
          <Ic name={pooled ? 'target' : 'clock'} />
          {t.slot ? clockText(clock, t.slot.from, format) : pooled ? 'All day' : 'Any time'}
        </button>
        <button ref={takes} type="button" className="px-dy-tb" data-testid={`day-takes-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'takes'} onClick={() => flip('takes')}>
          {task.estimate_minutes ? `Takes ${shortMinutes(task.estimate_minutes)}` : 'Set how long'}
        </button>
        <span className="px-grow" />
        {t.today ? (
          <button type="button" className="px-dy-tb" onClick={() => act.tomorrow(t)}>Tomorrow</button>
        ) : (
          <button type="button" className="px-dy-tb" onClick={() => act.today(t)}><Ic name="sun" />Add to today</button>
        )}
        <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid={`open-details-${task.id}`} aria-haspopup="dialog" aria-label={tr('Open task details')} title={tr('Open task details')} onClick={() => act.details(task.id)}><Ic name="expand" /></button>
        <InboxDelete icon="trash" title={task.title} testId={`day-delete-${task.id}`} onDelete={() => act.remove(t)} />
        <button type="button" className="px-btn px-btn--sm px-btn--primary" data-testid={`day-start-${task.id}`} disabled={why !== null} title={why ?? undefined} onClick={() => act.start(t)}>
          <Ic name="play" className="px-ic px-ic--solid" /> {t.blocked ? 'Start anyway' : 'Start'}
        </button>
      </div>
      {pop === 'day' && <DayPop anchor={day} value={task.due_date} todayDate={clock.date} onPick={plan} onClose={close} />}
      {pop === 'takes' && <DurationPop anchor={takes} value={task.estimate_minutes} onPick={(m) => act.estimate(t, m)} onClose={close} />}
      {pop === 'time' && (
        <TimePop
          anchor={time}
          clock={clock}
          format={format}
          value={pooled ? POOLED : (t.span?.from ?? null)}
          from={next}
          to={Math.max(24 * 60 - 15, Math.min(next + 180, clock.end - 15))}
          off={(m) => taken.some((s) => m >= s.from && m < s.to)}
          any
          label="What time"
          onPick={(m) => act.time(t, m)}
          onClose={close}
        />
      )}
    </div>
  );
}

/** A task finished today. Its check brings it back; a press opens its details. */
export const DayDoneLine = memo(function DayDoneLine({ item, clock, format, act }: { item: DoneTodayItem; clock: DayClock; format: ClockFormat; act: DayActions }) {
  const { task } = item;
  const minutes = item.consumedMinutes;
  return (
    <li className="px-trow px-trow--done px-dy-row" data-testid={`myday-done-${task.id}`} data-flip-id={task.id} data-project={item.projectId ?? ''}>
      <div className="px-dy-line" onClick={(e) => !(e.target instanceof Element && e.target.closest('.px-ckb')) && act.details(task.id)}>
        <button type="button" className="px-ckb px-ckb--done" data-testid={`reopen-${task.id}`} aria-label="Reopen" title="Reopen" onClick={() => act.reopen(task.id)}><CheckFace /></button>
        <span className="px-dy-tt px-t-title">
          <button type="button" className="px-dy-title" data-testid={`title-${task.id}`} aria-haspopup="dialog">{task.title}</button>
          {item.unfocused ? <UnfocusedTag /> : <span className="px-dy-tag">{item.projectTitle ?? ''}</span>}
        </span>
        <span className="px-dy-left" data-testid={`logged-${task.id}`} title="Logged">{minutes >= 0.5 ? shortMinutes(minutes) : ''}</span>
        <span className="px-dy-when">{task.completed_at ? clockText(clock, clock.of(Date.parse(task.completed_at)), format) : ''}</span>
      </div>
    </li>
  );
});
