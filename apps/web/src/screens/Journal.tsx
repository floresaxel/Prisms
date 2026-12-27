/**
 * Journal: a column to find a day by, and the open day's sheet.
 *
 * The column is a month calendar (JournalMonth), one Filter button, and the notes —
 * BY DATE (months, newest first) or BY TAG (one group per tag, a note listed under
 * each tag it carries). The sheet is the day's note and its log (DayJournalPanel with
 * `sheet`). Each scrolls on its own, inside the frame the Layout draws for this
 * screen. In a narrow window the column folds into a calendar button in the top bar.
 *
 * The month list is LAZY: a month subscribes its rows only while it is expanded or on
 * the calendar (the ref-counted `useJournalMonths` manager, shared with the Agenda's
 * day panel), so years of journaling never weigh down sync. Reading by tag needs every
 * month's notes, so that mode holds the last MONTHS_SHOWN months while it is open.
 *
 * The filter is on tag, project and vision together. The project / vision part keeps
 * days whose generated day log touches that project or vision (clocked time, scheduled
 * or completed work), and narrows the open day's log too.
 *
 * ← and → step a day while no field has the focus. The .zip archive download lives only
 * in Settings › Data & portability (server-sourced: every month, even ones never synced
 * to this device).
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { addDays, ancestorsOf, asEpochMillis, dayLogRefs, filterDayLog, initialSortOrder, MAX_TITLE_LENGTH, sortOrderBetween, type DayLogRef, type Instant, type JournalEntry } from '@prisms/core';
import {
  Ic,
  isJournalContentEmpty,
  useActivityInbox,
  useCommands,
  useDayLogsByDate,
  useFactContext,
  useJournalMonths,
  useNodeTree,
  type CommandContext,
} from '@prisms/ui';
import { PageActions, PageHead } from '../components/PageHead';

import { prefersReducedMotion } from '../agenda-motion';
import { AnchorPop } from '../components/AnchorPop';
import { DayJournalPanel, type JournalSheet } from '../components/DayJournal';
import { Fading } from '../components/Fading';
import { GlassToast, type GlassToastAction } from '../components/GlassToast';
import { JournalFilterMenu } from '../components/JournalFilterMenu';
import { JournalMonth } from '../components/JournalMonth';
import { NoteSwap } from '../components/NoteSwap';
import { useTabSwap } from '../components/tabSwap';
import { useScrollFade } from '../components/useScrollFade';
import { dayLabel, monthLabel, stepMonth } from '../journal-dates';
import { isJournalFilterActive, toDayLogFilter, useJournalFilter } from '../journal-filter';
import { tr } from '../terms';
import { useVisionHex } from '../vision-colour';
import { formatWeekNumber, useWeekFormatPref, weekNumberOf, type WeekFormat } from '../week-format';

const MONTHS_SHOWN = 12;
/** How long the lists' fades are, and how long a toast stays. */
const FADE_PX = 40;
const TOAST_MS = 4500;
/** Below this the column folds into the top bar's calendar button. */
const NARROW = '(max-width: 760px)';
const MONTH_ANIM_MS = 194;
const MONTH_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';

const canAnimate = (el: HTMLElement): boolean =>
  typeof el.animate === 'function' && !prefersReducedMotion();

function cloneDaysGhost(el: HTMLElement): HTMLElement {
  const ghost = el.cloneNode(true) as HTMLElement;
  for (const n of [ghost, ...ghost.querySelectorAll<HTMLElement>('[data-testid], [id]')]) {
    n.removeAttribute('data-testid');
    n.removeAttribute('id');
  }
  ghost.classList.add('px-jn-days--ghost', 'px-jn-days--anim');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  return ghost;
}

/** Month keys 'YYYY-MM', newest first, from `fromMonth` back `count` months. */
function monthsBack(fromMonth: string, count: number): string[] {
  let y = Number(fromMonth.slice(0, 4));
  let m = Number(fromMonth.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (--m === 0) { m = 12; y--; }
  }
  return out;
}

/** A stored row counts as a note on its own when it has text or a title. */
const isNoteRow = (e: JournalEntry): boolean => !isJournalContentEmpty(e.content) || e.title.trim() !== '';

type View = 'date' | 'tag';
const UNTAGGED = '\u0000untagged';

/**
 * One day in the list. `entry` is the day's row, or null for a day that is a note
 * only because something was scheduled, completed or clocked on it (no row yet —
 * it is created the first time the day is titled or written).
 */
interface JournalItem {
  date: string;
  entry: JournalEntry | null;
}

/** The note's own title; '' = untitled, and the row then shows its date alone. */
const titleOf = (entry: JournalEntry | null): string => entry?.title.trim() ?? '';

/** A day's row in either list: date, title, and the note's tags as quiet chips. */
function DayRow({ item, selected, withMonth = false, onSelect }: { item: JournalItem; selected: boolean; withMonth?: boolean; onSelect: () => void }) {
  const { date, entry } = item;
  const tags = entry?.tags ?? [];
  const title = titleOf(entry);
  return (
    <button
      className={`px-jn-d${selected ? ' px-jn-d--sel' : ''}`}
      data-testid={`journal-day-${date}`}
      aria-current={selected}
      onClick={onSelect}
    >
      <span className="px-jn-d-date">{dayLabel(date, withMonth)}</span>
      {title && <span className="px-jn-d-title">{title}</span>}
      {tags.length > 0 && (
        <span className="px-jn-d-tags" data-testid={`journal-day-tags-${date}`}>
          {tags.map((t) => (
            <span key={t}>#{t}</span>
          ))}
        </span>
      )}
    </button>
  );
}

/**
 * "Today" — the first row of the list. Opens today's note, which may not exist
 * yet: an empty day has no row in the database (an empty note is never stored),
 * so this row cannot be derived from the notes and must not depend on one.
 */
function TodayRow({
  date,
  entry,
  active,
  selected,
  onSelect,
}: {
  date: string;
  entry: JournalEntry | null;
  /** Something was scheduled, completed or clocked today: a note even with no text. */
  active: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const title = titleOf(entry);
  return (
    <div className="px-jn-today-wrap">
      <button
        className={`px-jn-d px-jn-today${selected ? ' px-jn-d--sel' : ''}`}
        data-testid="journal-today"
        aria-current={selected}
        title={`Open today (${date})`}
        onClick={onSelect}
      >
        <span className="px-jn-d-date">Today, {dayLabel(date)}</span>
        {title && <span className="px-jn-d-title">{title}</span>}
        {!entry && !active && (
          <span className="px-jn-d-title px-jn-today-empty" data-testid="journal-today-empty">No note yet</span>
        )}
        {entry && entry.tags.length > 0 && (
          <span className="px-jn-d-tags">
            {entry.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </span>
        )}
      </button>
    </div>
  );
}

function MonthSection({
  month,
  isOpen,
  days,
  pinned,
  selectedDay,
  filterOn,
  weekFormat,
  onToggle,
  onSelectDay,
}: {
  month: string;
  isOpen: boolean;
  days: JournalItem[];
  /** Today, which has its own row at the top of the list: counted here, not listed twice. */
  pinned: string;
  selectedDay: string;
  filterOn: boolean;
  weekFormat: WeekFormat;
  onToggle: () => void;
  onSelectDay: (date: string) => void;
}) {
  const rows = useMemo(() => days.filter((d) => d.date !== pinned), [days, pinned]);
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const daysRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<Animation | null>(null);
  const ghostRef = useRef<HTMLElement | null>(null);
  const pendingCollapseRef = useRef<{ ghost: HTMLElement; fromH: number; fromPad: string; fromOpacity: number } | null>(null);
  const wasOpenRef = useRef<boolean | null>(null);
  const lastHRef = useRef<number>(0);

  function handleToggle() {
    const el = daysRef.current;
    if (isOpen && el && canAnimate(el)) {
      const fromH = el.getBoundingClientRect().height;
      const cs = getComputedStyle(el);
      pendingCollapseRef.current = {
        ghost: cloneDaysGhost(el),
        fromH,
        fromPad: cs.paddingBottom || '8px',
        fromOpacity: Number(cs.opacity) || 1,
      };
      animRef.current?.cancel();
      animRef.current = null;
    }
    onToggle();
  }

  useLayoutEffect(() => {
    const section = sectionRef.current;
    const el = daysRef.current;
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;

    if (wasOpen === null) {
      lastHRef.current = isOpen && el ? el.getBoundingClientRect().height : 0;
      return;
    }

    if (!isOpen) {
      const pending = pendingCollapseRef.current;
      pendingCollapseRef.current = null;
      animRef.current?.cancel();
      animRef.current = null;
      ghostRef.current?.remove();
      ghostRef.current = null;
      lastHRef.current = 0;

      if (pending && section && canAnimate(section) && pending.fromH >= 0.5) {
        const { ghost, fromH, fromPad, fromOpacity } = pending;
        section.appendChild(ghost);
        ghostRef.current = ghost;
        const a = ghost.animate(
          [
            { height: `${fromH}px`, paddingBottom: fromPad, opacity: fromOpacity },
            { height: '0px', paddingBottom: '0px', opacity: 0 },
          ],
          { duration: MONTH_ANIM_MS, easing: MONTH_EASE, fill: 'forwards' },
        );
        const cleanup = () => {
          ghost.remove();
          if (ghostRef.current === ghost) ghostRef.current = null;
        };
        a.onfinish = cleanup;
        a.oncancel = cleanup;
      }
      return;
    }

    if (!el) return;
    let from = lastHRef.current;
    let fromPad = from === 0 ? '0px' : '8px';
    let fromOpacity = from === 0 ? 0 : 1;

    if (!wasOpen) {
      const ghost = ghostRef.current;
      if (ghost) {
        from = ghost.getBoundingClientRect().height;
        const cs = getComputedStyle(ghost);
        fromPad = cs.paddingBottom;
        fromOpacity = Number(cs.opacity) || 1;
        for (const a of ghost.getAnimations?.() ?? []) a.cancel();
        ghost.remove();
        ghostRef.current = null;
      } else {
        from = 0;
        fromPad = '0px';
        fromOpacity = 0;
      }
    } else if (animRef.current) {
      from = el.getBoundingClientRect().height;
      const cs = getComputedStyle(el);
      fromPad = cs.paddingBottom;
      fromOpacity = Number(cs.opacity) || 1;
    }

    animRef.current?.cancel();
    animRef.current = null;
    const to = el.getBoundingClientRect().height;
    const toPad = getComputedStyle(el).paddingBottom || '8px';
    lastHRef.current = to;

    if (Math.abs(to - from) < 0.5 || !canAnimate(el)) {
      el.classList.remove('px-jn-days--anim');
      return;
    }

    el.classList.add('px-jn-days--anim');
    const a = el.animate(
      [
        { height: `${from}px`, paddingBottom: fromPad, opacity: fromOpacity },
        { height: `${to}px`, paddingBottom: toPad, opacity: 1 },
      ],
      { duration: MONTH_ANIM_MS, easing: MONTH_EASE },
    );
    animRef.current = a;
    const done = () => {
      if (animRef.current !== a) return;
      animRef.current = null;
      el.classList.remove('px-jn-days--anim');
    };
    a.onfinish = done;
    a.oncancel = done;
  }, [isOpen, days, filterOn, weekFormat]);

  useEffect(() => () => {
    animRef.current?.cancel();
    animRef.current = null;
    ghostRef.current?.remove();
    ghostRef.current = null;
  }, []);

  return (
    <div ref={sectionRef} className="px-jn-m">
      <button
        className="px-jn-mh"
        data-testid={`journal-month-${month}`}
        aria-expanded={isOpen}
        onClick={handleToggle}
      >
        <Ic name="chevd" className="px-ic px-jn-mh-chev" />
        <span className="px-jn-mh-label">{monthLabel(month)}</span>
        {isOpen && <span className="px-jn-mh-n">{days.length} note{days.length === 1 ? '' : 's'}</span>}
      </button>
      {isOpen && (
        <div ref={daysRef} className="px-jn-days">
          {days.length === 0 && (
            <p className="px-muted px-jn-empty">{filterOn ? 'No notes match these filters.' : 'No notes this month.'}</p>
          )}
          {rows.map((e, i) => {
            const cur = weekNumberOf(e.date, weekFormat);
            const prev = i > 0 ? weekNumberOf(rows[i - 1]!.date, weekFormat) : null;
            const showWeek = cur.week > 0 && (!prev || prev.year !== cur.year || prev.week !== cur.week);
            return (
              <Fragment key={e.date}>
                {showWeek && (
                  <div className="px-jn-week" data-testid={`journal-week-${month}-${cur.year}-W${cur.week}`}>
                    {formatWeekNumber(e.date, weekFormat)}
                  </div>
                )}
                <DayRow item={e} selected={selectedDay === e.date} onSelect={() => onSelectDay(e.date)} />
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

function useNarrow(): boolean {
  const query = useMemo(() => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null), []);
  const [narrow, setNarrow] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const on = () => setNarrow(query.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, [query]);
  return narrow;
}

/** Keys that belong to something else: a field, a dialog, a menu. */
const keysTaken = (target: EventTarget | null): boolean =>
  (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="listbox"], [role="menu"]') !== null)) ||
  document.querySelector('.px-scrim, .px-apop, .px-menu-pop') !== null;

export function Journal({ ctx }: { ctx: CommandContext }) {
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  const fc = useFactContext();
  const today = fc.today(now);
  const curMonth = today.slice(0, 7);

  const monthList = useMemo(() => monthsBack(curMonth, MONTHS_SHOWN), [curMonth]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([curMonth]));
  const [selectedDay, setSelectedDay] = useState<string>(today);
  /** The month the calendar shows: it follows the open day, and its arrows move it alone. */
  const [calMonth, setCalMonth] = useState(curMonth);
  const [view, setViewState] = useState<View>('date');
  // The note list blurs out and back in when the grouping changes (tabSwap.ts).
  const [listRef, swapList] = useTabSwap();
  const setView = (v: View) => {
    if (v !== view) swapList(() => setViewState(v));
  };
  const { filter, patch, clear } = useJournalFilter();
  const narrow = useNarrow();
  const findRef = useRef<HTMLButtonElement>(null);
  const [finding, setFinding] = useState(false);
  const weekFormat = useWeekFormatPref();

  // By date holds only the expanded months (lazy); by tag needs them all. The
  // current month is always held, so the Today row can show today's note even
  // while that month is collapsed (it is the month the app is already syncing).
  const heldMonths = useMemo(
    () => [...new Set([...(view === 'tag' ? monthList : expanded), curMonth, calMonth])],
    [view, monthList, expanded, curMonth, calMonth],
  );
  const { entries } = useJournalMonths(heldMonths);
  const todayNote = useMemo(
    () => entries.find((e) => e.entry_date === today && isNoteRow(e)) ?? null,
    [entries, today],
  );

  // Every day's generated log, for the project / vision filter and its options.
  const dayLogs = useDayLogsByDate();
  const { project_id, vision_id } = toDayLogFilter(filter);
  const dayFilterOn = project_id !== null || vision_id !== null;
  const refs = useMemo(() => {
    const projects = new Map<string, DayLogRef>();
    const visions = new Map<string, DayLogRef>();
    for (const log of dayLogs.values()) {
      const r = dayLogRefs(log);
      for (const p of r.projects) projects.set(p.id, p);
      for (const v of r.visions) visions.set(v.id, v);
    }
    // keep a chosen project/vision selectable even if no day mentions it any more
    if (filter.project) projects.set(filter.project.id, filter.project);
    if (filter.vision) visions.set(filter.vision.id, filter.vision);
    const byTitle = (a: DayLogRef, b: DayLogRef) => a.title.localeCompare(b.title);
    return { projects: [...projects.values()].sort(byTitle), visions: [...visions.values()].sort(byTitle) };
  }, [dayLogs, filter.project, filter.vision]);

  // Notes that exist, before any filter. A day is a note when it has text or a title
  // of its own — or when something was scheduled, completed or clocked on it, even
  // with no text (the generated day log says so). An empty, untitled, quiet day is not.
  const notes = useMemo<JournalItem[]>(() => {
    const held = new Set(heldMonths);
    const rowOf = new Map(entries.map((e) => [e.entry_date, e] as const));
    const byDate = new Map<string, JournalItem>();
    for (const e of entries) if (isNoteRow(e)) byDate.set(e.entry_date, { date: e.entry_date, entry: e });
    for (const date of dayLogs.keys()) {
      if (!byDate.has(date) && held.has(date.slice(0, 7))) byDate.set(date, { date, entry: rowOf.get(date) ?? null });
    }
    return [...byDate.values()];
  }, [entries, dayLogs, heldMonths]);

  // Tags available to pick = tags on the notes currently held, with counts.
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) for (const t of n.entry?.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    if (filter.tag && !counts.has(filter.tag)) counts.set(filter.tag, 0);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [notes, filter.tag]);

  const visible = useMemo(
    () =>
      notes.filter((n) => {
        if (filter.tag !== null && !(n.entry?.tags ?? []).includes(filter.tag)) return false;
        if (dayFilterOn && filterDayLog(dayLogs.get(n.date), { project_id, vision_id }) === null) return false;
        return true;
      }),
    [notes, filter.tag, dayFilterOn, dayLogs, project_id, vision_id],
  );

  const daysByMonth = useMemo(() => {
    const m = new Map<string, JournalItem[]>();
    for (const e of visible) {
      const k = e.date.slice(0, 7);
      let list = m.get(k);
      if (!list) { list = []; m.set(k, list); }
      list.push(e);
    }
    for (const list of m.values()) list.sort((a, b) => (a.date < b.date ? 1 : -1)); // newest day first
    return m;
  }, [visible]);

  // By tag: one group per tag, A–Z, then the untagged. A note with two tags is
  // listed under both — that is what "sort by the tag it has" means for a set.
  const tagGroups = useMemo(() => {
    const groups = new Map<string, JournalItem[]>();
    for (const n of visible) {
      const tags = n.entry?.tags ?? [];
      for (const t of tags.length > 0 ? tags : [UNTAGGED]) {
        if (filter.tag !== null && t !== filter.tag) continue; // filtered to one tag: just its group
        let list = groups.get(t);
        if (!list) { list = []; groups.set(t, list); }
        list.push(n);
      }
    }
    for (const list of groups.values()) list.sort((a, b) => (a.date < b.date ? 1 : -1));
    return [...groups.entries()].sort(([a], [b]) => (a === UNTAGGED ? 1 : b === UNTAGGED ? -1 : a.localeCompare(b)));
  }, [visible, filter.tag]);

  function toggle(month: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(month)) next.delete(month);
      else next.add(month);
      return next;
    });
  }

  /** Open a day, from anywhere: the calendar turns to its month and the list opens it. */
  const openDay = useCallback((date: string) => {
    const month = date.slice(0, 7);
    setSelectedDay(date);
    setCalMonth(month);
    setExpanded((prev) => (prev.has(month) ? prev : new Set(prev).add(month)));
    setFinding(false);
  }, []);

  // the open day's row stays in view when the day was picked somewhere else
  const columnRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    columnRef.current?.querySelector('.px-jn-d--sel')?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedDay]);

  // each day starts at the top of its sheet
  const sheetHost = useRef<HTMLDivElement>(null);
  const sheetRef = useScrollFade<HTMLDivElement>(FADE_PX, sheetHost);
  useLayoutEffect(() => {
    if (sheetRef.current) sheetRef.current.scrollTop = 0;
  }, [selectedDay, sheetRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented || keysTaken(e.target)) return;
      e.preventDefault();
      openDay(addDays(selectedDay, e.key === 'ArrowLeft' ? -1 : 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedDay, openDay]);

  // ── what just happened, with a way back where there is one ──
  const [toast, setToast] = useState<{ message: ReactNode; action?: GlassToastAction } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showToast = useCallback((message: ReactNode, undo?: () => void) => {
    clearTimeout(toastTimer.current);
    const hide = () => {
      clearTimeout(toastTimer.current);
      setToast(null);
    };
    setToast({ message, action: undo && { label: 'Undo', testId: 'journal-toast-undo', onClick: () => { hide(); undo(); } } });
    toastTimer.current = setTimeout(hide, TOAST_MS);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // ── a line of the note, as an unassigned task ──
  const commands = useCommands(ctx);
  const activities = useActivityInbox();
  const makeRef = useRef({ commands, last: activities.at(-1)?.sort_order ?? null });
  makeRef.current = { commands, last: activities.at(-1)?.sort_order ?? null };
  const makeTask = useCallback(
    (text: string) => {
      const title = text.slice(0, MAX_TITLE_LENGTH).trim();
      if (title === '') return showToast('Put the cursor on a line first');
      const { commands: run, last } = makeRef.current;
      void run
        .createActivity({ title, sortOrder: last === null ? initialSortOrder() : sortOrderBetween(last, null) })
        .then((id) => showToast(tr('Added to your unassigned tasks'), () => void run.softDelete(id)));
    },
    [showToast],
  );

  const filterOn = isJournalFilterActive(filter);
  const written = useMemo(() => new Set(entries.filter(isNoteRow).map((e) => e.entry_date as string)), [entries]);
  const fits = useMemo(() => (filterOn ? new Set(visible.map((v) => v.date)) : null), [filterOn, visible]);
  const minutesOf = useCallback((d: string) => dayLogs.get(d)?.clocked_minutes ?? 0, [dayLogs]);
  const turnMonth = useCallback((n: 1 | -1) => setCalMonth((m) => stepMonth(m, n)), []);
  const visionHex = useVisionHex();
  const tree = useNodeTree();
  const hexOfProject = (id: string) => (tree.byId.has(id) ? visionHex(ancestorsOf(tree, id).find((a) => a.node_type === 'vision')?.id) : null);

  const suggestions = useMemo(() => tagCounts.map(([t]) => t), [tagCounts]);
  const patchRef = useRef(patch);
  patchRef.current = patch;
  const tagOn = useRef(filter.tag);
  tagOn.current = filter.tag;
  const sheet = useMemo<JournalSheet>(
    () => ({
      suggestions,
      onDay: openDay,
      onTag: (t) => patchRef.current({ tag: tagOn.current === t ? null : t }),
      onToast: showToast,
      onMakeTask: makeTask,
    }),
    [suggestions, openDay, showToast, makeTask],
  );

  const column = (
    <div className="px-jn-col" ref={columnRef}>
      <JournalMonth
        month={calMonth}
        selected={selectedDay}
        today={today}
        weekFormat={weekFormat}
        written={written}
        minutesOf={minutesOf}
        fits={fits}
        onMonth={turnMonth}
        onPick={openDay}
      />
      <div className="px-jn-bar" data-testid="journal-bar" role="toolbar" aria-label="Journal view and filters">
        <div className="px-jn-seg" role="group" aria-label="Group notes by">
          <button type="button" data-testid="journal-view-date" aria-pressed={view === 'date'} onClick={() => setView('date')}>By date</button>
          <button type="button" data-testid="journal-view-tag" aria-pressed={view === 'tag'} onClick={() => setView('tag')}>By tag</button>
        </div>
        <JournalFilterMenu
          filter={filter}
          tags={tagCounts}
          visions={refs.visions}
          projects={refs.projects}
          hexOf={visionHex}
          hexOfProject={hexOfProject}
          patch={patch}
          clear={clear}
        />
      </div>
      <Fading className="px-jn-list" fadePx={FADE_PX}>
        <div data-testid="journal-months" ref={listRef}>
          {/* First in the list in both views, and independent of the filters: it is a
              way BACK, not a note, so it stays even when today has nothing written and
              no note row exists. */}
          <TodayRow date={today} entry={todayNote} active={dayLogs.has(today)} selected={selectedDay === today} onSelect={() => openDay(today)} />
          {view === 'tag' ? (
            <div data-testid="journal-tag-groups">
              {tagGroups.length === 0 && (
                <p className="px-jn-empty" data-testid="journal-empty">
                  {filterOn ? 'No notes match these filters.' : 'No notes yet.'}
                </p>
              )}
              {tagGroups.map(([tag, list]) => (
                <div key={tag} className="px-jn-m" data-testid={`journal-group-${tag === UNTAGGED ? 'untagged' : tag}`}>
                  <div className="px-jn-mh px-jn-mh--static">
                    <span className="px-jn-mh-label">{tag === UNTAGGED ? 'Untagged' : `#${tag}`}</span>
                    <span className="px-jn-mh-n">{list.length} note{list.length === 1 ? '' : 's'}</span>
                  </div>
                  <div className="px-jn-days">
                    {list.map((e) => (
                      <DayRow key={e.date} item={e} withMonth selected={selectedDay === e.date} onSelect={() => openDay(e.date)} />
                    ))}
                  </div>
                </div>
              ))}
              <p className="px-jn-empty">Notes from the last {MONTHS_SHOWN} months.</p>
            </div>
          ) : (
            monthList.map((month) => (
              <MonthSection
                key={month}
                month={month}
                isOpen={expanded.has(month)}
                days={daysByMonth.get(month) ?? []}
                pinned={today}
                selectedDay={selectedDay}
                filterOn={filterOn}
                weekFormat={weekFormat}
                onToggle={() => toggle(month)}
                onSelectDay={openDay}
              />
            ))
          )}
        </div>
      </Fading>
    </div>
  );

  return (
    <section className={`px-journal-view${narrow ? ' px-journal-view--narrow' : ''}`}>
      <PageHead>
        <h1>Journal</h1>
        {narrow && (
          <PageActions>
            <button ref={findRef} type="button" className="px-btn px-btn--icon" data-testid="journal-find-day" aria-label="Find a day" title="Find a day" aria-expanded={finding} onClick={() => setFinding((o) => !o)}>
              <Ic name="cal" />
            </button>
          </PageActions>
        )}
      </PageHead>
      {!narrow && column}
      {narrow && finding && (
        <AnchorPop anchor={findRef} onClose={() => setFinding(false)} width={310} label="Find a day" className="px-pjf-pop px-jn-findpop" noFocus>
          {column}
        </AnchorPop>
      )}

      <div className="px-td-fade px-jn-sheet" ref={sheetHost}>
        <div className="px-td-fade-in px-jn-page" ref={sheetRef} data-testid="journal-sheet">
          <div className="px-jn-editor">
            {/* key by day so the editor re-initializes per day (J4/D3); NoteSwap
                holds the outgoing day on screen long enough to fade it out. */}
            <NoteSwap swapKey={selectedDay}>
              <DayJournalPanel key={selectedDay} date={selectedDay} ctx={ctx} sheet={sheet} />
            </NoteSwap>
          </div>
        </div>
      </div>
      <GlassToast message={toast?.message ?? null} action={toast?.action} className="px-rf-toast px-ag-toast" role="status" data-testid="journal-toast" />
    </section>
  );
}
