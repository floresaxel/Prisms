/**
 * Could be added, at the right of the itinerary: what is not on the day yet, each task with
 * the hour it would take. That is the first gap that holds it; for one with a place to go
 * to, a dry and calm one before any other. Folded it is a slim strip with how many wait for
 * today. Pressed, a task opens under its own line: note, steps, and what it is planned with;
 * a press on the opened card's empty space folds it again (useFoldOnEmpty).
 *
 * Rows are `li.px-trow`, so they leave, enter and check off with the app's own
 * animations (row-exit.ts). A task is only ever here or among the stops, so `clock-in-<id>`
 * is one button wherever it is.
 *
 * Testids: day-could, day-could-open, day-could-fold, day-could-new, day-list, day-list-<list>,
 * day-filling, worklist, myday-row-<id> (myday-done-<id>), check-<id>, title-<id>, day-add-<id>,
 * day-left-<id>, day-sub-<id>; opened: task-open-<id>, day-note-<id>, clock-in-<id>
 * (force-clock-in-<id> on a blocked one), day-tomorrow-<id>, day-due-<id>, day-takes-<id>,
 * day-place-<id>, day-project-<id>, pin-<id>, open-details-<id>, day-delete-<id>.
 */
import { memo, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import { MAX_DESCRIPTION_LENGTH, type Place, type TaskStep } from '@prisms/core';
import { Ic, Skeleton, type DoneTodayItem } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { useDueDateFormatPref, type DueDateFormat } from '../due-date-format';
import { takesOf, whereOf, type Where } from '../myday-door';
import { isUniversallyPinned } from '../myday-lists';
import { clockText, DAY_LIST_LABEL, type DayClock, type DayListKey, type DayTask, type Span } from '../myday-page';
import type { ProjectPickGroup } from '../project-pick-groups';
import { FlipRows } from '../row-flip';
import { dueWord, shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import type { Weather, WeatherPrefs } from '../weather';
import { AnchorPop } from './AnchorPop';
import { CheckFace } from './CheckFace';
import { InboxCheck } from './CompleteInbox';
import { lengthText } from './DayCards';
import { PlaceLine } from './DayWeather';
import { Fading } from './Fading';
import { InboxDelete } from './InboxDelete';
import { PinButton } from './PinButton';
import { PlacePicker } from './PlacePicker';
import { ProjectPicker } from './ProjectPicker';
import { SlideOpen } from './SlideOpen';
import { SubstepPanel } from './Substeps';
import { EditableTitle } from './TaskDetail';
import { DayPop, DurationPop } from './TaskPlanPops';
import { UnfocusedTag } from './UnfocusedTag';
import type { DayActions } from './useDayActions';
import type { DayDrag } from './useDayDrag';
import { useFoldOnEmpty } from './useFoldOnEmpty';
import type { NewProjectApi } from './useNewProject';
import { AutomatedMark } from './Why';

const NO_STEPS: readonly TaskStep[] = [];

export const lateText = (days: number): string => `${days} ${days === 1 ? 'day' : 'days'} late`;

/** When a task is due, as its row says it. */
export function dueText(t: DayTask, clock: DayClock, dates: DueDateFormat): string {
  const due = t.task.due_date;
  return due === null ? '' : t.late > 0 ? lateText(t.late) : `Due ${dueWord(due, clock.date, dates).replace('Today', 'today').replace('Tomorrow', 'tomorrow')}`;
}

// ── a task ──

export interface CouldRowProps {
  t: DayTask;
  /** What the list has to say about it, in place of its project. */
  note: string | null;
  /** The minute it would be put at, or null: no gap holds it. */
  slot: number | null;
  /** The weather where it is, at that time. */
  w: Weather | null;
  prefs: WeatherPrefs;
  open: boolean;
  /** Picked with the arrow keys. */
  picked: boolean;
  steps: readonly TaskStep[];
  /** Why nothing can be started now, or null. */
  lock: string | null;
  clock: DayClock;
  format: ClockFormat;
  recent: readonly Place[];
  pickGroups: readonly ProjectPickGroup[];
  newProject: NewProjectApi | undefined;
  act: DayActions;
  drag: DayDrag;
}

/** The task looks the same: it is worked out again each minute, and most of the rows have not changed. */
function sameTask(a: DayTask, b: DayTask): boolean {
  return (
    a === b ||
    (a.task === b.task && a.projectTitle === b.projectTitle && a.blocked === b.blocked && a.blockedBy === b.blockedBy && a.today === b.today && a.late === b.late && a.pinned === b.pinned &&
      Math.round(a.logged) === Math.round(b.logged) && a.item?.committedBlockId === b.item?.committedBlockId && a.allDay?.id === b.allDay?.id && a.focus?.session.block.id === b.focus?.session.block.id)
  );
}
const sameWeather = (a: Weather | null, b: Weather | null): boolean => a === b || (a !== null && b !== null && (Object.keys(a) as (keyof Weather)[]).every((k) => a[k] === b[k]));

const CouldRow = memo(
  function CouldRow(p: CouldRowProps) {
    const { t, act, open, clock, format, drag, slot } = p;
    const { task } = t;
    const dates = useDueDateFormatPref();
    const row = useRef<HTMLLIElement>(null);
    const where = whereOf(task);
    const due = dueText(t, clock, dates);
    const sub = p.note ?? t.projectTitle ?? (task.habit_id !== null ? 'Habit' : due === '' && !where ? tr('No project') : '');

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

    return (
      <li ref={row} className={`px-trow px-dy-cd${open ? ' px-dy-cd--open' : ''}${t.blocked ? ' px-dy-cd--blocked' : ''}${p.picked ? ' px-dy-cd--picked' : ''}`} data-testid={`myday-row-${task.id}`} data-flip-id={task.id} data-project={t.projectId ?? ''} onClick={foldOnEmpty} onKeyDown={onKeyDown}>
        <div className="px-dy-cd-l" onClick={onClick} onPointerDown={(e: ReactPointerEvent<HTMLElement>) => drag.row(e, t)}>
          {t.capture ? (
            <InboxCheck activity={task} onComplete={() => act.check(t)} testId={`check-${task.id}`} />
          ) : (
            <button type="button" className="px-ckb" data-testid={`check-${task.id}`} aria-label="check off" disabled={t.blocked} title={t.blocked ? 'Finish what it waits on first' : undefined} onClick={() => act.check(t)}><CheckFace /></button>
          )}
          <div className="px-dy-cd-m">
            <span className="px-dy-cd-t px-t-title">
              {open ? <EditableTitle node={task} commands={act.commands} /> : <button type="button" className="px-dy-title" data-row-title data-testid={`title-${task.id}`} aria-expanded={false}>{task.title}</button>}
              <AutomatedMark row={task} testId={`why-task-${task.id}`} />
              {t.pinned && <span className="px-t-pinned" title="Pinned to the top"><Ic name={isUniversallyPinned(task) ? 'pinned' : 'pin'} /></span>}
            </span>
            {(due !== '' || sub !== '') && (
              <small data-testid={`day-sub-${task.id}`}>
                {due !== '' && !t.blocked && <span className={t.late > 0 ? 'px-dy-late' : undefined}>{due}</span>}
                {sub !== '' && <span>{sub}</span>}
              </small>
            )}
            {where && <PlaceLine where={where} w={p.w} prefs={p.prefs} />}
          </div>
          <span className="px-dy-cd-e" data-testid={`day-left-${task.id}`} title={t.logged >= 1 ? `${shortMinutes(t.logged)} logged${task.estimate_minutes ? ` of ${shortMinutes(task.estimate_minutes)}` : ''}` : undefined}>{lengthText(t)}</span>
          {t.blocked ? null : slot === null ? (
            <span className="px-dy-cd-no" title="No free stretch before you stop is long enough. It can still be dragged onto the hours">No gap</span>
          ) : (
            <button type="button" className="px-dy-add" data-testid={`day-add-${task.id}`} title={`Put it on the day at ${clockText(clock, slot, format)}${t.left === null ? ', for half an hour' : ''}`} onClick={() => act.add(t, slot)}><Ic name="plus" />{clockText(clock, slot, format)}</button>
          )}
        </div>
        <SlideOpen open={open} className="px-dy-slide">
          <Opened {...p} where={where} />
        </SlideOpen>
      </li>
    );
  },
  (a, b) => (Object.keys(b) as (keyof CouldRowProps)[]).every((k) => (k === 't' ? sameTask(a.t, b.t) : k === 'w' ? sameWeather(a.w, b.w) : Object.is(a[k], b[k]))),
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

/** What opens under a line: its note and steps, what to do with it, then what it is planned with. */
function Opened({ t, act, clock, steps, lock, recent, pickGroups, newProject, where }: CouldRowProps & { where: Where | null }) {
  const { task } = t;
  const [pop, setPop] = useState<'day' | 'takes' | null>(null);
  const day = useRef<HTMLButtonElement>(null);
  const takes = useRef<HTMLButtonElement>(null);
  const flip = (which: typeof pop) => setPop(pop === which ? null : which);
  const close = () => setPop(null);
  const why = (t.capture ? tr('Assign it to a project first') : null) ?? lock;
  return (
    <div className="px-dy-open" data-testid={`task-open-${task.id}`} data-no-drag>
      <Note t={t} act={act} />
      {!t.capture && <SubstepPanel taskId={task.id} steps={steps} commands={act.commands} />}
      <div className="px-dy-ctl">
        <button type="button" className="px-btn px-btn--sm" data-testid={t.blocked ? `force-clock-in-${task.id}` : `clock-in-${task.id}`} disabled={why !== null} title={why ?? (t.blocked ? 'Start it although it waits on something' : undefined)} onClick={() => act.start(t)}>
          <Ic name="play" className="px-ic px-ic--solid" /> {t.blocked ? 'Start anyway' : 'Start now'}
        </button>
        <button type="button" className="px-dy-tb" data-testid={`day-tomorrow-${task.id}`} onClick={() => act.tomorrow(t)}>Tomorrow</button>
        <button ref={day} type="button" className="px-dy-tb" data-testid={`day-due-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'day'} onClick={() => flip('day')}>Pick a day<Ic name="chevd" /></button>
      </div>
      <div className="px-dy-ctl px-dy-ctl--more">
        {task.habit_id === null && <ProjectPicker groups={pickGroups} value={t.capture ? '' : (task.parent_id ?? '')} placeholder={tr('Assign to a project')} onChange={(id) => id !== '' && act.assign(task, id)} testId={`day-project-${task.id}`} ariaLabel={tr('Project')} newProject={newProject} />}
        <button ref={takes} type="button" className="px-dy-tb" data-testid={`day-takes-${task.id}`} aria-haspopup="dialog" aria-expanded={pop === 'takes'} onClick={() => flip('takes')}>{task.estimate_minutes ? `Takes ${shortMinutes(task.estimate_minutes)}` : 'Set how long'}</button>
        <PlacePicker value={where} recent={recent} testId={`day-place-${task.id}`} onPick={(place) => act.placeTask(t, place)} />
        <span className="px-dy-ctl-i">
          <PinButton id={task.id} pinned={t.pinned} universal={isUniversallyPinned(task)} onToggle={() => act.pin(t)} />
          <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid={`open-details-${task.id}`} aria-haspopup="dialog" aria-label={tr('Open task details')} title={tr('Open task details')} onClick={() => act.details(task.id)}><Ic name="expand" /></button>
          <InboxDelete icon="trash" title={task.title} testId={`day-delete-${task.id}`} onDelete={() => act.remove(t)} />
        </span>
      </div>
      {pop === 'day' && <DayPop anchor={day} value={task.due_date} todayDate={clock.date} onPick={(date) => act.plan(t, date)} onClose={close} />}
      {pop === 'takes' && <DurationPop anchor={takes} value={task.estimate_minutes} onPick={(m) => act.estimate(t, m)} onClose={close} />}
    </div>
  );
}

/** A task finished today. Its check brings it back; a press opens its details. */
const DoneRow = memo(function DoneRow({ item, clock, format, act }: { item: DoneTodayItem; clock: DayClock; format: ClockFormat; act: DayActions }) {
  const { task } = item;
  const minutes = item.consumedMinutes;
  return (
    <li className="px-trow px-trow--done px-dy-cd" data-testid={`myday-done-${task.id}`} data-flip-id={task.id} data-project={item.projectId ?? ''}>
      <div className="px-dy-cd-l" onClick={(e) => !(e.target instanceof Element && e.target.closest('.px-ckb')) && act.details(task.id)}>
        <button type="button" className="px-ckb px-ckb--done" data-testid={`reopen-${task.id}`} aria-label="Reopen" title="Reopen" onClick={() => act.reopen(task.id)}><CheckFace /></button>
        <div className="px-dy-cd-m">
          <span className="px-dy-cd-t px-t-title"><button type="button" className="px-dy-title" data-testid={`title-${task.id}`} aria-haspopup="dialog">{task.title}</button></span>
          <small>{item.unfocused ? <UnfocusedTag /> : <span>{item.projectTitle ?? ''}</span>}</small>
        </div>
        <span className="px-dy-cd-e" data-testid={`logged-${task.id}`} title="Logged">{minutes >= 0.5 ? shortMinutes(minutes) : ''}</span>
        <span className="px-dy-cd-e px-dy-cd-at">{task.completed_at ? clockText(clock, clock.of(Date.parse(task.completed_at)), format) : ''}</span>
      </div>
    </li>
  );
});

// ── the side ──

/** What a list with nothing in it says. */
const NOTHING: Record<DayListKey, string> = {
  today: 'Nothing else is waiting for today.',
  available: 'Everything is on the day.',
  overdue: 'Nothing is overdue.',
  blocked: 'Nothing is blocked.',
  priority: 'Nothing else has a priority.',
  started: 'Nothing else is started.',
  bottlenecks: 'Nothing else holds other work up.',
  done: 'Nothing done yet today.',
};

export interface DayCouldProps {
  open: boolean;
  list: DayListKey;
  /** The lists there are, in order, with how many each has. */
  lists: readonly { key: DayListKey; count: number }[];
  /** The gap being filled: everything that fits in it, whatever the list. */
  fill: Span | null;
  rows: readonly DayTask[];
  done: readonly DoneTodayItem[];
  /** How many wait for today. */
  waiting: number;
  openId: string | null;
  picked: string | null;
  stepsOf: ReadonlyMap<string, readonly TaskStep[]>;
  noteOf: (t: DayTask) => string | null;
  slotOf: (t: DayTask) => number | null;
  weatherFor: (where: Where | null, span: Span) => Weather | null;
  /** The minute it is, for what has no slot. */
  at: number;
  hydrated: boolean;
  /** The bar a new task is typed in. */
  capture: ReactNode;
  row: Omit<CouldRowProps, 't' | 'note' | 'slot' | 'w' | 'open' | 'picked' | 'steps'>;
  onFold: (open: boolean) => void;
  onNew: () => void;
  onList: (list: DayListKey) => void;
  onUnfill: () => void;
}

export const DayCould = memo(function DayCould({ open, list, lists, fill, rows, done, waiting, openId, picked, stepsOf, noteOf, slotOf, weatherFor, at, hydrated, capture, row, onFold, onNew, onList, onUnfill }: DayCouldProps) {
  const menu = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const box = useRef<HTMLUListElement>(null);
  const { clock, format, act } = row;
  const count = lists.find((l) => l.key === list)?.count ?? 0;
  const isDone = list === 'done' && !fill;
  const ids = isDone ? done.map((d) => d.task.id) : rows.map((t) => t.id);
  return (
    <section className="px-dy-pane px-dy-pane--could" data-shut={!open || undefined} aria-label={tr('Could be added')} data-testid="day-could">
      <div className="px-dy-rail" inert={open}>
        <button type="button" className="px-dy-rail-b" data-testid="day-could-open" title="Show what could be added (C)" onClick={() => onFold(true)}>
          <Ic name="foldl" />
          <b>{hydrated ? waiting : ''}</b>
          <span>Could be added</span>
        </button>
        <button type="button" className="px-dy-rail-o" data-testid="day-could-new" title={tr('Add a task for today (N)')} aria-label={tr('Add a task for today')} onClick={onNew}><Ic name="plus" /></button>
      </div>
      <div className="px-dy-pane-in" inert={!open}>
        <div className="px-dy-ph">
          <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid="day-could-fold" title="Fold this away (C)" aria-label="Fold Could be added away" onClick={() => onFold(false)}><Ic name="foldr" /></button>
          <h2>Could be added</h2>
          {fill ? (
            <button type="button" className="px-dy-tb px-dy-tb--on" data-testid="day-filling" title="Show all again" onClick={onUnfill}>Fits {clockText(clock, fill.from, format)} to {clockText(clock, fill.to, format)}<Ic name="x" /></button>
          ) : (
            <button ref={menu} type="button" className="px-dy-tb" data-testid="day-list" aria-haspopup="menu" aria-expanded={picking} onClick={() => setPicking(!picking)}>{DAY_LIST_LABEL[list]} <small>{hydrated ? count : ''}</small><Ic name="chevd" /></button>
          )}
          {picking && !fill && (
            <AnchorPop anchor={menu} onClose={() => setPicking(false)} width={200} label="Lists" className="px-dy-pop px-dy-menu" testId="day-list-menu" noFocus>
              {lists.map((l) => (
                <button key={l.key} type="button" className="px-dy-mi" data-testid={`day-list-${l.key}`} aria-current={l.key === list || undefined} onClick={() => { setPicking(false); onList(l.key); }}>
                  <span>{DAY_LIST_LABEL[l.key]}</span>
                  <small>{l.count}</small>
                </button>
              ))}
            </AnchorPop>
          )}
        </div>
        {capture}
        {/* keyed: another list is another page, not rows coming and going */}
        <Fading key={fill ? `fill${fill.from}` : list} className="px-dy-scroll px-dy-list" fadePx={34}>
          <FlipRows enabled orderIds={ids} listRef={box}>
            <ul ref={box} className="px-dy-rows" data-testid="worklist" data-list={fill ? 'fill' : list}>
              {ids.length === 0 && <li className="px-dy-nil">{!hydrated ? <Skeleton testId="worklist-skeleton" /> : fill ? 'Nothing left fits in there.' : NOTHING[list]}</li>}
              {isDone
                ? done.map((d) => <DoneRow key={d.task.id} item={d} clock={clock} format={format} act={act} />)
                : rows.map((t) => {
                    const slot = slotOf(t);
                    const where = whereOf(t.task);
                    const from = slot ?? at;
                    return <CouldRow key={t.id} {...row} t={t} note={noteOf(t)} slot={slot} w={where ? weatherFor(where, { from, to: from + takesOf(t) }) : null} open={openId === t.id} picked={picked === t.id} steps={stepsOf.get(t.id) ?? NO_STEPS} />;
                  })}
            </ul>
          </FlipRows>
        </Fading>
      </div>
    </section>
  );
});
