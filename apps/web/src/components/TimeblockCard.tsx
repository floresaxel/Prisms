/**
 * Reimagined Timeblock creation popover & edit inspector card for the Agenda.
 *
 * Supports:
 * - Task timeblocks (default non-blocking, optional "Blocks other items")
 * - Non-task timeblocks & Blocked-off time with a reason (never creates a fake task node)
 * - Focus time: a timeblock that holds up to five tasks (FocusPool)
 * - Logged breaks (rendered in the same unified timeblock model)
 * - Start/end time & quick duration chips, lock/anchor, optional note, quick-open Task Details, unschedule/delete
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { addDays, allDayLength, daysBetween, type Instant } from '@prisms/core';
import { Ic, type AgendaBlock, type AgendaTask, type IconName, type PrismsCommands, type VisionColor } from '@prisms/ui';

import { fmtDuration } from '../agenda-days';
import { breakTakenText } from '../break';
import { fitLength, FOCUS_TITLE, isFocus } from '../focus-session';
import { AgendaEventColor } from './AgendaTaskColor';
import { FocusPool } from './FocusPool';
import { MonthGrid } from './MonthGrid';
import { shiftMonth } from './project-detail-dates';
import { tr } from '../terms';
import { Select } from './Select';

const QUICK_DURATIONS = [
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
] as const;


/** The lengths a click sets, and on focus time the one its tasks add up to. */
function QuickDurations({ duration, fit, onPick }: { duration: number; fit: number | null; onPick: (minutes: number) => void }) {
  return (
    <div className="px-tb-chips" aria-label="Quick duration">
      {QUICK_DURATIONS.map((d) => (
        <button
          key={d.minutes}
          type="button"
          className={`px-tb-chip${duration === d.minutes ? ' px-tb-chip--on' : ''}`}
          data-testid={`tb-dur-${d.minutes}`}
          onClick={() => onPick(d.minutes)}
        >
          {d.label}
        </button>
      ))}
      {fit !== null && !QUICK_DURATIONS.some((d) => d.minutes === fit) && (
        <button type="button" className={`px-tb-chip${duration === fit ? ' px-tb-chip--on' : ''}`} data-testid="tb-dur-fit" title={tr('As long as its tasks add up to')} onClick={() => onPick(fit)}>
          {tr('Fit tasks')} · {fmtDuration(fit)}
        </button>
      )}
    </div>
  );
}

/** What "Blocks" does, in full: its label is short so the four options share one line. */
const BLOCKS_TITLE = 'Blocks other items: nothing else is scheduled over it';

/** One of the card's options: an icon and a word, tinted while it is on. */
function Option({
  icon,
  label,
  title,
  on,
  lit = on,
  disabled,
  testId,
  onClick,
}: {
  icon: IconName;
  label: string;
  title?: string;
  on: boolean;
  /** Tinted, when that is not the same as on (its picker is open). */
  lit?: boolean;
  disabled?: boolean;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`px-tb-toggle${lit ? ' px-tb-toggle--on' : ''}`} data-testid={testId} aria-pressed={on} disabled={disabled} title={title} onClick={onClick}>
      <Ic name={icon} />
      <span>{label}</span>
    </button>
  );
}

/** Start and end on one line, with how long that is. */
function TimeRange({
  startMin,
  endMin,
  disabled,
  onStart,
  onEnd,
}: {
  startMin: number;
  endMin: number;
  disabled?: boolean;
  onStart: (minutes: number) => void;
  /** Only an end after the start is passed on. */
  onEnd: (minutes: number) => void;
}) {
  return (
    <div className="px-tb-times">
      <input
        type="time"
        className="px-num"
        aria-label="Start"
        data-testid="tb-start"
        disabled={disabled}
        value={minsToTimeInput(startMin)}
        onChange={(e) => {
          const next = parseTimeInput(e.target.value);
          if (next !== null) onStart(next);
        }}
      />
      <span aria-hidden="true">–</span>
      <input
        type="time"
        className="px-num"
        aria-label="End"
        data-testid="tb-end"
        disabled={disabled}
        value={minsToTimeInput(endMin)}
        onChange={(e) => {
          const next = parseTimeInput(e.target.value);
          if (next !== null && next > startMin) onEnd(next);
        }}
      />
      <em data-testid="tb-length">{fmtDuration(endMin - startMin)}</em>
    </div>
  );
}

/** The note: one quiet line that grows with what is written in it. */
function NoteField({ value, onChange, onBlur }: { value: string; onChange: (note: string) => void; onBlur?: () => void }) {
  return (
    <label className="px-tb-row px-tb-row--note">
      <Ic name="note" />
      <textarea className="px-tb-note" data-testid="tb-note" aria-label="Note" rows={1} placeholder="Add a note" value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />
    </label>
  );
}

/** The longest an all-day item runs: a year at most. */
const MAX_ALL_DAY_DAYS = 366;

const QUICK_REASONS = ['Appointment', 'Commute', 'Lunch', 'Focus buffer'] as const;

/** Where an all-day item turned back into a timed one starts (minutes from midnight): 9 am. */
const ALL_DAY_OFF_START_MIN = 9 * 60;

/** "Thu 10 Dec" for an ISO date, read as a calendar date (no time zone). */
function fmtDayHeading(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/**
 * The days an all-day item runs over, picked as a stay or a flight is: From is
 * the day it is on, Until is chosen on a calendar that opens under the two, the
 * days between them tinted as the pointer goes. (Its first day moves with its bar.)
 */
function AllDaySpan({ date, days, todayDate, disabled, onDays }: { date: string; days: number; todayDate: string; disabled?: boolean; onDays: (days: number) => void }) {
  const end = addDays(date, days - 1);
  /** The month on show while the calendar is open. */
  const [ym, setYm] = useState<string | null>(null);
  const [aim, setAim] = useState<string | null>(null);
  const field = useRef<HTMLButtonElement | null>(null);
  const cal = useRef<HTMLDivElement | null>(null);
  const open = ym !== null && !disabled;
  const close = () => {
    setYm(null);
    setAim(null);
    field.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (open) cal.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);
  const until = open && aim !== null && aim >= date ? aim : end;
  const count = daysBetween(date, until) + 1;
  return (
    <div
      className={`px-tb-range${open ? ' px-tb-range--open' : ''}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        e.stopPropagation(); // the calendar only, not the card
        close();
      }}
    >
      <button
        ref={field}
        type="button"
        className="px-tb-range-f"
        data-testid="tb-days"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? close() : setYm(end.slice(0, 7)))}
      >
        <span>
          <small>From</small>
          <b data-testid="tb-from">{fmtDayHeading(date)}</b>
        </span>
        <Ic name="chevr" />
        <span className="px-tb-range-to">
          <small>Until</small>
          <b data-testid="tb-until">{fmtDayHeading(until)}</b>
        </span>
        <em>{count === 1 ? '1 day' : `${count} days`}</em>
      </button>
      {open && (
        <div ref={cal} className="px-tb-range-cal" data-testid="tb-range-cal">
          <MonthGrid
            ym={ym}
            value={until}
            start={date}
            due={until}
            todayDate={todayDate}
            min={date}
            max={addDays(date, MAX_ALL_DAY_DAYS - 1)}
            prev={ym > date.slice(0, 7)}
            onMonth={(step) => setYm(shiftMonth(ym, step))}
            onAim={setAim}
            onPick={(day) => {
              close();
              if (day !== end) onDays(daysBetween(date, day) + 1);
            }}
          />
        </div>
      )}
    </div>
  );
}
/** Format minutes-from-midnight (0..1439) as "HH:MM" for `<input type="time">`. */
export function minsToTimeInput(mins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(mins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Parse "HH:MM" to minutes-from-midnight, or null if malformed. */
export function parseTimeInput(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export interface CreateDraftFields {
  title: string;
  isTask: boolean;
  blocksOthers: boolean;
  anchored: boolean;
  note: string;
  linkedTaskId: string | null;
  /** Scheduled for the whole day (the header's all-day lane), not a stretch of hours. */
  allDay: boolean;
  /** …and for how many days, from the drafted one on. */
  allDayDays: number;
  /** An event's colour (a task has its vision's, or its own). */
  color: VisionColor | null;
  /** Focus time: the tasks pooled in it so far (null: not focus time). */
  focusTasks: string[] | null;
}

export interface TimeblockCreateCardProps {
  /** The day it is drafted on. */
  date: string;
  /** Marked in the all-day item's calendar. */
  todayDate?: string;
  /** Minutes from midnight for start and end. */
  startMinOfDay: number;
  endMinOfDay: number;
  fields: CreateDraftFields;
  availableTasks: readonly AgendaTask[];
  /** Every task still to do: what focus time can hold. */
  allTasks?: readonly AgendaTask[];
  cardRef: RefObject<HTMLDivElement | null>;
  placement: 'right' | 'left';
  onChangeFields: (patch: Partial<CreateDraftFields>) => void;
  onChangeTimes: (startMinOfDay: number, endMinOfDay: number) => void;
  onCommit: () => void;
  onCancel: () => void;
}

/** Gap between the slot and the card, and between the card and the window edge. */
const POP_GAP = 8;
const POP_MARGIN = 8;

/**
 * Keeps the create card beside its slot while living outside the Agenda's
 * scrolling grid: the grid clips its overflow and paints glass over its top
 * and bottom, which used to cut the card off. `anchor` sits in the slot; the
 * card is fixed to the window, on the asked side unless it doesn't fit there,
 * and slid up or down to stay fully on screen. It follows the slot as the
 * grid scrolls, the window resizes, or the card's own height changes.
 */
function usePinnedBeside(
  anchor: RefObject<HTMLElement | null>,
  card: RefObject<HTMLDivElement | null>,
  placement: 'right' | 'left',
  /** Changes when the slot moves (a draft carried to another time): the card goes with it. */
  follow?: number,
  /** An all-day slot: under the foot of its day's lane, so its bar stays in view over the days it runs on to. */
  below = false,
): void {
  useLayoutEffect(() => {
    const slotOf = () => (below ? anchor.current?.closest<HTMLElement>('.px-cal-allday') : null) ?? anchor.current?.parentElement;
    const place = () => {
      const slot = slotOf();
      const el = card.current;
      if (!slot || !el) return;
      const r = slot.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rightX = r.right + POP_GAP;
      const leftX = r.left - POP_GAP - w;
      const fitsRight = rightX + w <= vw - POP_MARGIN;
      const fitsLeft = leftX >= POP_MARGIN;
      let x = placement === 'right' ? (fitsRight || !fitsLeft ? rightX : leftX) : fitsLeft || !fitsRight ? leftX : rightX;
      x = Math.max(POP_MARGIN, Math.min(x, vw - POP_MARGIN - w));
      const y = Math.max(POP_MARGIN, Math.min(below ? r.bottom + POP_GAP : r.top, vh - POP_MARGIN - h));
      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
      // which side of the slot it opened on: it grows out of (and back into) that edge
      el.dataset.side = x >= r.right ? 'right' : 'left';
    };
    place();
    // capture: the grid scrolls inside its own box, not the window
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (ro && card.current) ro.observe(card.current);
    const slot = slotOf();
    if (ro && slot) ro.observe(slot);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      ro?.disconnect();
    };
  }, [anchor, card, placement, follow, below]);
}

/**
 * The card's exit. It unmounts the moment the draft closes (save, Cancel, Esc,
 * a click elsewhere), so the out animation plays on an inert copy left where
 * it stood, which removes itself once the animation ends. A StrictMode
 * re-mount leaves the card in the page, so the copy is only made once the
 * card has really gone. The copy goes back into the parent the card had (the
 * window for the popover, the task list's panel for the inspector), so the
 * same CSS places it where the card stood.
 */
function useExitCopy(card: RefObject<HTMLDivElement | null>, outClass: string): void {
  useLayoutEffect(() => {
    const el = card.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    return () => {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const copy = el.cloneNode(true) as HTMLDivElement;
      // what was typed lives in the fields' properties, not their attributes
      const from = el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
      const to = copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
      from.forEach((f, i) => {
        const t = to[i];
        if (t) t.value = f.value;
      });
      for (const n of [copy, ...Array.from(copy.querySelectorAll('[data-testid], [id]'))]) {
        n.removeAttribute('data-testid');
        n.removeAttribute('id');
      }
      copy.removeAttribute('role');
      copy.setAttribute('aria-hidden', 'true');
      copy.inert = true;
      copy.classList.add(outClass);
      queueMicrotask(() => {
        if (el.isConnected || !parent.isConnected) return;
        parent.appendChild(copy);
        const done = () => copy.remove();
        // only its own animation: one playing inside it must not cut it short
        copy.addEventListener('animationend', (e) => e.target === copy && done());
        window.setTimeout(done, 400); // in case the animation never runs
      });
    };
  }, [card, outClass]);
}

/**
 * Floating creation card anchored beside a drafted slot on the Agenda grid.
 * Preserves keyboard-first speed (title auto-focused, Enter saves, Esc cancels)
 * while making Blocked-off time and Task timeblock parameters 1 click away.
 */
export function TimeblockCreateCard({
  date,
  todayDate = '',
  startMinOfDay,
  endMinOfDay,
  fields,
  availableTasks,
  allTasks = availableTasks,
  cardRef,
  placement,
  onChangeFields,
  onChangeTimes,
  onCommit,
  onCancel,
}: TimeblockCreateCardProps) {
  const duration = Math.max(15, endMinOfDay - startMinOfDay);
  const focus = fields.focusTasks;
  const pooled = (focus ?? []).flatMap((id) => {
    const t = allTasks.find((x) => x.task.id === id);
    return t ? [{ id, title: t.task.title, done: false }] : [];
  });
  const modeSummary = fields.isTask
    ? fields.blocksOthers
      ? tr('Scheduled task · blocks other items & scheduler')
      : tr('Scheduled task · flexible (does not block other items)')
    : fields.blocksOthers
      ? 'Blocked-off time · marks this window unavailable'
      : 'Timeblock · note on schedule (non-blocking)';
  const summary = focus ? null : fields.allDay ? `All day · ${fields.isTask ? tr('scheduled task') : 'timeblock'} for ${fields.allDayDays > 1 ? `${fields.allDayDays} days` : 'the whole day'}` : modeSummary;

  const handleToggleTask = () => {
    const nextIsTask = !fields.isTask;
    onChangeFields({
      isTask: nextIsTask,
      linkedTaskId: nextIsTask ? fields.linkedTaskId : null,
      // Deselecting Task defaults blocking ON for effortless Blocked-off time;
      // selecting Task defaults blocking OFF per user preference.
      blocksOthers: !nextIsTask,
    });
  };

  const anchorRef = useRef<HTMLSpanElement | null>(null);
  usePinnedBeside(anchorRef, cardRef, placement, startMinOfDay, fields.allDay);
  useExitCopy(cardRef, 'px-tb-popover--out');

  return (
    <>
      <span ref={anchorRef} hidden />
      {createPortal(
    <div
      ref={cardRef}
      className={`px-tb-popover px-tb-popover--${placement}`}
      data-testid="timeblock-create-card"
      role="dialog"
      aria-label="New timeblock"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="px-tb-head">
        <span className="px-tb-badge" data-kind={focus ? 'focus' : fields.isTask ? 'task' : fields.blocksOthers ? 'blocked' : 'timeblock'}>
          {focus && <Ic name="target" />}
          {focus ? FOCUS_TITLE : fields.isTask ? tr('Task timeblock') : fields.blocksOthers ? 'Blocked-off time' : 'Timeblock'}
        </span>
        <button
          type="button"
          className="px-btn px-btn--ghost px-tb-close"
          data-testid="tb-cancel"
          aria-label="Cancel timeblock"
          onClick={onCancel}
        >
          <Ic name="x" />
        </button>
      </div>

      <input
        className="px-input px-tb-title-input"
        data-testid="slot-draft-title"
        aria-label={fields.isTask ? tr('New task title') : 'Timeblock title or reason'}
        placeholder={focus ? FOCUS_TITLE : fields.isTask ? tr('Add a task') : 'Reason (e.g., Appointment, Commute, Lunch)'}
        autoFocus={!focus} // focus time has its name: the search for its tasks takes the typing
        value={fields.title}
        onChange={(e) => onChangeFields({ title: e.target.value, linkedTaskId: null })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onCommit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        onBlur={(e) => {
          if (focus) return; // its card is filled in over several clicks: a press outside it saves it (Agenda.tsx)
          const next = e.relatedTarget as Node | null;
          if (next && cardRef.current?.contains(next)) return;
          onCommit();
        }}
      />

      {focus && (
        <FocusPool tasks={pooled} all={allTasks} minutes={fields.allDay ? null : duration} autoFocus onChange={(focusTasks) => onChangeFields({ focusTasks })} />
      )}

      {!fields.isTask && !focus && (
        <div className="px-tb-chips" aria-label="Quick reasons">
          {QUICK_REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              className={`px-tb-chip${fields.title === reason ? ' px-tb-chip--on' : ''}`}
              data-testid={`tb-reason-${reason.toLowerCase().replace(/\s+/g, '-')}`}
              onClick={() => onChangeFields({ title: reason })}
            >
              {reason}
            </button>
          ))}
        </div>
      )}

      {fields.isTask && availableTasks.length > 0 && (
        <label className="px-tb-field">
          <span className="px-tb-lbl">{tr('Or schedule existing task')}</span>
          <Select
            className="px-select px-tb-select"
            data-testid="tb-existing-task"
            value={fields.linkedTaskId ?? ''}
            onChange={(e) => {
              const id = e.target.value || null;
              const picked = id ? availableTasks.find((t) => t.task.id === id) : null;
              onChangeFields({
                linkedTaskId: id,
                title: picked ? picked.task.title : fields.title,
              });
            }}
          >
            <option value="">{tr('Create new task from title above')}</option>
            {availableTasks.map((t) => (
              <option key={t.task.id} value={t.task.id}>
                {t.task.title}
              </option>
            ))}
          </Select>
        </label>
      )}

      <div className="px-tb-toggles">
        {!focus && <Option icon="tasklist" label={tr('Task')} on={fields.isTask} testId="tb-toggle-task" onClick={handleToggleTask} />}
        <Option icon="cal" label="All day" title="Schedule it for the whole day" on={fields.allDay} testId="tb-toggle-allday" onClick={() => onChangeFields({ allDay: !fields.allDay })} />
        <Option icon="lock" label="Lock" title="Lock time so this timeblock stays put" on={fields.anchored} testId="tb-toggle-anchor" onClick={() => onChangeFields({ anchored: !fields.anchored })} />
        <Option icon="ban" label="Blocks" title={BLOCKS_TITLE} on={fields.blocksOthers} testId="tb-toggle-blocks" onClick={() => onChangeFields({ blocksOthers: !fields.blocksOthers })} />
      </div>
      {summary !== null && <div className="px-tb-hint">{summary}</div>}

      {fields.allDay ? (
        <AllDaySpan date={date} days={fields.allDayDays} todayDate={todayDate} onDays={(allDayDays) => onChangeFields({ allDayDays })} />
      ) : (
      <>
      <TimeRange
        startMin={startMinOfDay}
        endMin={endMinOfDay}
        onStart={(nextStart) => onChangeTimes(nextStart, Math.min(24 * 60 - 1, Math.max(nextStart + 15, nextStart + duration)))}
        onEnd={(nextEnd) => onChangeTimes(startMinOfDay, nextEnd)}
      />

      <QuickDurations duration={duration} fit={focus && fitLength(allTasks, focus)} onPick={(m) => onChangeTimes(startMinOfDay, Math.min(24 * 60 - 1, startMinOfDay + m))} />
      </>
      )}

      <div className="px-tb-extras">
        <NoteField value={fields.note} onChange={(note) => onChangeFields({ note })} />
        {/* (focus time wears its own colour until its card gives it another) */}
        {!fields.isTask && !focus && <AgendaEventColor picked={fields.color} onPick={(color) => onChangeFields({ color })} />}
      </div>

      <div className="px-tb-actions">
        <button
          type="button"
          className="px-btn px-btn--primary"
          data-testid="tb-save"
          disabled={!focus && fields.title.trim() === '' && !fields.linkedTaskId}
          onClick={onCommit}
        >
          {focus ? 'Schedule focus time' : fields.isTask ? tr('Schedule task') : fields.blocksOthers ? 'Block off time' : 'Save timeblock'}
        </button>
        <button type="button" className="px-btn px-btn--ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>,
        document.body,
      )}
    </>
  );
}

export interface TimeblockEditCardProps {
  block: AgendaBlock;
  /** Marked in the all-day item's calendar. */
  todayDate: string;
  allTasks: readonly AgendaTask[];
  commands: PrismsCommands;
  dateOf: (instant: Instant) => string;
  minutesOf: (instant: Instant) => number;
  toIso: (date: string, minutesFromMidnight: number) => string;
  /** An all-day item's span: `date`'s local midnight → the one `days` later. */
  dayBounds: (date: string, days: number) => { startsAt: string; endsAt: string };
  onOpenTask: (taskId: string) => void;
  onClose: () => void;
  /** Unschedule / Delete, when the screen does it itself (the Agenda: with an Undo); else the card deletes and closes. */
  onDelete?: (block: AgendaBlock) => void;
  /** Under the title: the tasks a focus session holds. */
  pool?: ReactNode;
  /** More about the block, between its note and its footer (the Agenda's tags). */
  children?: ReactNode;
}

/**
 * Inspector card for an existing Agenda timeblock (task, blocked-off, custom, or
 * break). It lies over the Agenda's task list (`.px-tb-card` is absolute in that
 * panel): it grows in out of a blur, and on close an inert copy blurs back out
 * where it stood (see `useExitCopy`), leaving the list as it was.
 */
export function TimeblockEditCard({
  block,
  todayDate,
  allTasks,
  commands,
  dateOf,
  minutesOf,
  toIso,
  dayBounds,
  onOpenTask,
  onClose,
  onDelete,
  pool,
  children,
}: TimeblockEditCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useExitCopy(cardRef, 'px-tb-card--out');
  const isTask = block.blockKind === 'task' && block.taskId !== null;
  const isBreak = block.blockKind === 'break';
  const focus = isFocus(block) ? block.focusTasks : null;

  const [titleDraft, setTitleDraft] = useState(block.title);
  const [noteDraft, setNoteDraft] = useState(block.note);
  const [pickingTask, setPickingTask] = useState(false);

  useEffect(() => {
    setTitleDraft(block.title);
    setNoteDraft(block.note);
    setPickingTask(false);
  }, [block.id, block.title, block.note]);

  const date = dateOf(block.startsAt);
  const startMin = minutesOf(block.startsAt);
  const endMin = Math.max(startMin + 1, minutesOf(block.endsAt));
  const duration = Math.max(1, Math.round((block.endsAt - block.startsAt) / 60_000));

  const kindLabel =
    block.status === 'suggested'
      ? 'Suggested timeblock'
      : isBreak
        ? 'Break'
        : focus
        ? FOCUS_TITLE
        : isTask
          ? block.blocksOthers
            ? tr('Blocking task timeblock')
            : tr('Task timeblock')
          : block.blocksOthers
            ? 'Blocked-off time'
            : 'Timeblock';

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === block.title) {
      setTitleDraft(block.title);
      return;
    }
    void commands.updateBlock({ id: block.id, title: trimmed });
  };

  const commitNote = () => {
    if (noteDraft === block.note) return;
    void commands.updateBlock({ id: block.id, note: noteDraft });
  };

  /** A break's times are the record of when it was actually taken: shown, never rewritten. */
  const timesFixed = block.anchored || isBreak;
  const applyTimes = (nextStart: number, nextEnd: number) => {
    if (timesFixed || nextEnd <= nextStart) return;
    void commands.moveBlock(block.id, toIso(date, nextStart), toIso(date, nextEnd));
  };

  /** How many days an all-day item runs over. */
  const days = allDayLength(block.startsAt, block.endsAt);
  const applyDays = (first: string, count: number) => {
    if (timesFixed) return;
    const { startsAt, endsAt } = dayBounds(first, count);
    void commands.moveBlock(block.id, startsAt, endsAt, true);
  };

  /**
   * All day on: the item moves to its day's header lane. Off: it takes a
   * morning slot as long as the task's estimate (an hour without one), to be
   * dragged or retimed from there.
   */
  const toggleAllDay = () => {
    if (timesFixed) return;
    if (block.allDay) {
      const estimate = isTask ? allTasks.find((t) => t.task.id === block.taskId)?.schedulable.estimateMinutes : undefined;
      const start = ALL_DAY_OFF_START_MIN;
      const end = Math.min(24 * 60 - 1, start + (estimate && estimate > 0 ? estimate : 60));
      void commands.moveBlock(block.id, toIso(date, start), toIso(date, end), false);
    } else {
      applyDays(date, 1);
    }
  };

  return (
    <div
      ref={cardRef}
      className="px-tb-card"
      data-testid="timeblock-card"
      data-block-id={block.id}
      role="dialog"
      aria-label="Timeblock details"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="px-tb-head">
        <div className="px-tb-head-left">
          <span
            className="px-tb-badge"
            data-kind={isBreak ? 'break' : focus ? 'focus' : isTask ? 'task' : block.blocksOthers ? 'blocked' : 'timeblock'}
          >
            {isBreak && <Ic name="coffee" />}
            {focus && <Ic name="target" />}
            {kindLabel}
          </span>
        </div>
        <button
          type="button"
          className="px-btn px-btn--ghost px-tb-close"
          data-testid="tb-close"
          aria-label="Close timeblock details"
          onClick={onClose}
        >
          <Ic name="x" />
        </button>
      </div>

      {isTask ? (
        <h3 className="px-tb-task-title">{block.title}</h3>
      ) : (
        <input
          className="px-input px-tb-title-input"
          data-testid="tb-title"
          aria-label="Timeblock title or reason"
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitTitle();
            }
          }}
        />
      )}

      {isBreak && block.plannedMinutes !== null && (
        <div className="px-tb-hint" data-testid="tb-break-meta">
          Logged break · {breakTakenText(block.endsAt - block.startsAt)} taken ({block.plannedMinutes}m planned)
        </div>
      )}

      {pool}

      {block.allDay ? (
        <>
          <AllDaySpan key={block.id} date={date} days={days} todayDate={todayDate} disabled={timesFixed} onDays={(n) => applyDays(date, n)} />
          {block.anchored && <div className="px-tb-hint">Locked: unlock it to change its days.</div>}
        </>
      ) : (
      <>
      <TimeRange
        startMin={startMin}
        endMin={endMin}
        disabled={timesFixed}
        onStart={(nextStart) => applyTimes(nextStart, Math.min(24 * 60 - 1, Math.max(nextStart + 15, nextStart + duration)))}
        onEnd={(nextEnd) => applyTimes(startMin, nextEnd)}
      />

      {isBreak ? null : block.anchored ? (
        <div className="px-tb-hint">Locked: unlock it to change its time.</div>
      ) : (
        <QuickDurations duration={duration} fit={focus && fitLength(allTasks, focus.map((t) => t.id))} onPick={(m) => applyTimes(startMin, Math.min(24 * 60 - 1, startMin + m))} />
      )}
      </>
      )}

      <div className="px-tb-toggles">
        {!isBreak && !focus && (
          <Option
            icon="tasklist"
            label={tr('Task')}
            on={isTask}
            lit={isTask || pickingTask}
            testId="tb-toggle-task"
            onClick={() => {
              if (isTask) {
                void commands.updateBlock({
                  id: block.id,
                  blockKind: 'timeblock',
                  taskId: null,
                  title: block.title || 'Timeblock',
                });
              } else {
                setPickingTask((v) => !v);
              }
            }}
          />
        )}
        {!isBreak && (
          <Option
            icon="cal"
            label="All day"
            title={block.allDay ? 'Give it a time instead' : 'Schedule it for the whole day'}
            on={block.allDay}
            disabled={block.anchored}
            testId="tb-toggle-allday"
            onClick={toggleAllDay}
          />
        )}
        <Option
          icon="lock"
          label="Lock"
          title={block.anchored ? 'Unlock timeblock' : 'Lock timeblock in place'}
          on={block.anchored}
          testId="tb-toggle-anchor"
          onClick={() => void commands.setBlockAnchor(block.id, block.anchored ? 'none' : 'both')}
        />
        <Option
          icon="ban"
          label="Blocks"
          title={BLOCKS_TITLE}
          on={block.blocksOthers}
          testId="tb-toggle-blocks"
          onClick={() => void commands.updateBlock({ id: block.id, blocksOthers: !block.blocksOthers })}
        />
      </div>

      {pickingTask && !isTask && (
        <label className="px-tb-field">
          <span className="px-tb-lbl">{tr('Link to a task')}</span>
          <Select
            className="px-select px-tb-select"
            data-testid="tb-task-picker"
            defaultValue=""
            onChange={(e) => {
              const id = e.target.value;
              if (!id) return;
              setPickingTask(false);
              void commands.updateBlock({ id: block.id, blockKind: 'task', taskId: id });
            }}
          >
            <option value="">{tr('Choose a task…')}</option>
            {allTasks.map((t) => (
              <option key={t.task.id} value={t.task.id}>
                {t.task.title}
              </option>
            ))}
          </Select>
        </label>
      )}

      <div className="px-tb-extras">
        <NoteField value={noteDraft} onChange={setNoteDraft} onBlur={commitNote} />
        {children}
      </div>

      {block.status === 'suggested' && (
        <div className="px-tb-actions">
          <button
            type="button"
            className="px-btn px-btn--primary"
            onClick={() => void commands.acceptSuggestion(block.id)}
          >
            Accept timeblock
          </button>
          <button
            type="button"
            className="px-btn px-btn--danger"
            onClick={() => {
              void commands.rejectSuggestion(block.id);
              onClose();
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="px-tb-actions px-tb-actions--footer">
        <button
          type="button"
          className="px-btn px-btn--danger"
          data-testid="tb-delete"
          onClick={() => {
            if (onDelete) {
              onDelete(block);
              return;
            }
            void commands.deleteBlock(block.id);
            onClose();
          }}
        >
          <Ic name="trash" />
          <span>{isTask ? 'Unschedule' : focus ? 'Delete focus time' : 'Delete timeblock'}</span>
        </button>
        {isTask && block.taskId && (
          <button
            type="button"
            className="px-btn px-btn--ghost px-tb-open-task"
            data-testid="tb-open-task"
            onClick={() => onOpenTask(block.taskId!)}
          >
            <span>Open details</span>
            <Ic name="chevr" />
          </button>
        )}
      </div>
    </div>
  );
}
