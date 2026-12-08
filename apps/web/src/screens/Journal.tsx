/**
 * Journal (web redesign W6) — a standalone month browser around the existing
 * day-note editor. The month list is LAZY: a month subscribes its rows only
 * when expanded (the ref-counted `useJournalMonths` manager, shared with the
 * Agenda's day panel), so years of journaling never weigh down sync — collapsed
 * months show no note count precisely because they were never pulled. The
 * current month opens expanded; picking any day loads it in the `DayJournalPanel`
 * editor. The .zip archive download lives only in Settings › Data & portability
 * (server-sourced: every month, even ones never synced to this device).
 *
 * Two ways to read the list — BY DATE (months, newest first) or BY TAG (one group
 * per tag, a note listed under each tag it carries) — and a filter on tag, project
 * and vision. The project / vision filter narrows to days whose generated day log
 * touches that project or vision (clocked time, scheduled or completed work), and
 * is the same filter the day-log footer under an open note uses.
 *
 * Reading by tag needs every month's notes, so that mode holds the last
 * MONTHS_SHOWN months' subscriptions while it is open; by-date mode still only
 * holds the months you have expanded.
 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { asEpochMillis, dayLogRefs, filterDayLog, type DayLogRef, type Instant, type JournalEntry } from '@prisms/core';
import {
  Ic,
  isJournalContentEmpty,
  truncatePlain,
  useDayLogsByDate,
  useFactContext,
  useJournalMonths,
  type CommandContext,
} from '@prisms/ui';
import { PageHead } from '../components/PageHead';

import { prefersReducedMotion } from '../agenda-motion';
import { DayJournalPanel } from '../components/DayJournal';
import { NoteSwap } from '../components/NoteSwap';
import { useTabSwap } from '../components/tabSwap';
import { isJournalFilterActive, toDayLogFilter, useJournalFilter } from '../journal-filter';
import { noteHeadingOf, useNoteTitleFormatPref } from '../note-date-format';
import { formatWeekNumber, useWeekFormatPref, weekNumberOf, type WeekFormat } from '../week-format';

const MONTHS_SHOWN = 12;
const DAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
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

/** 'YYYY-MM' → 'July 2026' (parsed as UTC so the label never drifts a day). */
function monthLabel(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** 'YYYY-MM-DD' → 'Sun 5'. */
function dayLabel(date: string): string {
  return `${DAY_LABEL[new Date(`${date}T00:00:00Z`).getUTCDay()]} ${Number(date.slice(8))}`;
}

/** First non-empty line, stripped of leading markdown markers, for the day preview. */
function noteTitle(content: string): string {
  const line = content.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  const clean = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '')
    .replace(/^>\s+/, '');
  return truncatePlain(clean, 42);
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

/** What the user wrote that can head a row — the title, else the first line; '' = neither. */
const ownTitleOf = (entry: JournalEntry | null): string =>
  entry ? entry.title.trim() || noteTitle(entry.content) : '';

/** A day's row in either list: date, title, and the note's tags as quiet chips. */
function DayRow({ item, selected, onSelect }: { item: JournalItem; selected: boolean; onSelect: () => void }) {
  const titleFormat = useNoteTitleFormatPref();
  const { date, entry } = item;
  const tags = entry?.tags ?? [];
  const own = ownTitleOf(entry);
  return (
    <button
      className={`px-jn-d${selected ? ' px-jn-d--sel' : ''}`}
      data-testid={`journal-day-${date}`}
      aria-current={selected}
      onClick={onSelect}
    >
      <span className="px-jn-d-date">{dayLabel(date)}</span>
      {/* a named note shows its NAME; an untitled one still shows its first line,
          which is more use than "Note · <date>". */}
      <span className={`px-jn-d-title${own ? '' : ' px-jn-d-title--auto'}`}>
        {own || noteHeadingOf(date, titleFormat)}
      </span>
      {tags.length > 0 && (
        <span className="px-jn-d-tags" data-testid={`journal-day-tags-${date}`}>
          {tags.map((t) => (
            <span key={t} className="px-jn-d-tag">#{t}</span>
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
  const titleFormat = useNoteTitleFormatPref();
  const own = ownTitleOf(entry);
  const preview = own || (entry || active ? noteHeadingOf(date, titleFormat) : null);
  return (
    <div className="px-jn-today-wrap">
      <button
        className={`px-jn-d px-jn-today${selected ? ' px-jn-d--sel' : ''}`}
        data-testid="journal-today"
        aria-current={selected}
        title={`Open today (${date})`}
        onClick={onSelect}
      >
        <span className="px-jn-d-date">Today · {dayLabel(date)}</span>
        {preview !== null ? (
          <span className={`px-jn-d-title${own ? '' : ' px-jn-d-title--auto'}`}>{preview}</span>
        ) : (
          <span className="px-jn-d-title px-jn-today-empty" data-testid="journal-today-empty">No note yet</span>
        )}
        {entry && entry.tags.length > 0 && (
          <span className="px-jn-d-tags">
            {entry.tags.map((t) => (
              <span key={t} className="px-jn-d-tag">#{t}</span>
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
  selectedDay,
  filterOn,
  weekFormat,
  onToggle,
  onSelectDay,
}: {
  month: string;
  isOpen: boolean;
  days: JournalItem[];
  selectedDay: string;
  filterOn: boolean;
  weekFormat: WeekFormat;
  onToggle: () => void;
  onSelectDay: (date: string) => void;
}) {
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
        {isOpen && <span className="px-tag px-tag--grey">{days.length} note{days.length === 1 ? '' : 's'}</span>}
      </button>
      {isOpen && (
        <div ref={daysRef} className="px-jn-days">
          {days.length === 0 && (
            <p className="px-muted px-jn-empty">{filterOn ? 'No notes match these filters.' : 'No notes this month.'}</p>
          )}
          {days.map((e, i) => {
            const cur = weekNumberOf(e.date, weekFormat);
            const prev = i > 0 ? weekNumberOf(days[i - 1]!.date, weekFormat) : null;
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

export function Journal({ ctx }: { ctx: CommandContext }) {
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  const fc = useFactContext();
  const today = fc.today(now);
  const curMonth = today.slice(0, 7);

  const monthList = useMemo(() => monthsBack(curMonth, MONTHS_SHOWN), [curMonth]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([curMonth]));
  const [selectedDay, setSelectedDay] = useState<string>(today);
  const [view, setViewState] = useState<View>('date');
  // The note list blurs out and back in when the grouping changes (tabSwap.ts).
  const [listRef, swapList] = useTabSwap();
  const setView = (v: View) => {
    if (v !== view) swapList(() => setViewState(v));
  };
  const { filter, patch, clear } = useJournalFilter();
  const weekFormat = useWeekFormatPref();

  // By date holds only the expanded months (lazy); by tag needs them all. The
  // current month is always held, so the Today row can show today's note even
  // while that month is collapsed (it is the month the app is already syncing).
  const heldMonths = useMemo(
    () => (view === 'tag' ? monthList : [...new Set([...expanded, curMonth])]),
    [view, monthList, expanded, curMonth],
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
        let list = groups.get(t);
        if (!list) { list = []; groups.set(t, list); }
        list.push(n);
      }
    }
    for (const list of groups.values()) list.sort((a, b) => (a.date < b.date ? 1 : -1));
    return [...groups.entries()].sort(([a], [b]) => (a === UNTAGGED ? 1 : b === UNTAGGED ? -1 : a.localeCompare(b)));
  }, [visible]);

  function toggle(month: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(month)) next.delete(month);
      else next.add(month);
      return next;
    });
  }

  /** Back to today: open its note and make sure its month is expanded in the list. */
  function goToday() {
    setSelectedDay(today);
    setExpanded((prev) => (prev.has(curMonth) ? prev : new Set(prev).add(curMonth)));
  }

  const filterOn = isJournalFilterActive(filter);
  const pickRef = (list: DayLogRef[], id: string): DayLogRef | null => list.find((r) => r.id === id) ?? null;

  return (
    <section className="px-journal-view">
      <PageHead>
        <h1>Journal</h1>
        <span className="px-page-sub">one note per day · markdown</span>
      </PageHead>

      <div className="px-jn-bar" data-testid="journal-bar" role="toolbar" aria-label="Journal view and filters">
        <div className="px-seg" role="group" aria-label="Group notes by">
          <button
            className={`px-seg-btn${view === 'date' ? ' px-seg-btn--on' : ''}`}
            data-testid="journal-view-date"
            aria-pressed={view === 'date'}
            onClick={() => setView('date')}
          >
            By date
          </button>
          <button
            className={`px-seg-btn${view === 'tag' ? ' px-seg-btn--on' : ''}`}
            data-testid="journal-view-tag"
            aria-pressed={view === 'tag'}
            onClick={() => setView('tag')}
          >
            By tag
          </button>
        </div>
        <select
          className="px-select px-jn-sel"
          data-testid="journal-filter-tag"
          aria-label="filter by tag"
          value={filter.tag ?? ''}
          onChange={(e) => patch({ tag: e.target.value || null })}
        >
          <option value="">All tags</option>
          {tagCounts.map(([t, n]) => (
            <option key={t} value={t}>#{t} ({n})</option>
          ))}
        </select>
        <select
          className="px-select px-jn-sel"
          data-testid="journal-filter-vision"
          aria-label="filter by vision"
          value={filter.vision?.id ?? ''}
          onChange={(e) => patch({ vision: pickRef(refs.visions, e.target.value) })}
        >
          <option value="">All visions</option>
          {refs.visions.map((v) => (
            <option key={v.id} value={v.id}>{v.title || '(untitled)'}</option>
          ))}
        </select>
        <select
          className="px-select px-jn-sel"
          data-testid="journal-filter-project"
          aria-label="filter by project"
          value={filter.project?.id ?? ''}
          onChange={(e) => patch({ project: pickRef(refs.projects, e.target.value) })}
        >
          <option value="">All projects</option>
          {refs.projects.map((p) => (
            <option key={p.id} value={p.id}>{p.title || '(untitled)'}</option>
          ))}
        </select>
        {filterOn && (
          <button className="px-btn" data-testid="journal-filter-clear" onClick={clear}>
            Clear filters
          </button>
        )}
      </div>

      <div className="px-jn-cols">
        <div className="px-jn-months" data-testid="journal-months" ref={listRef}>
          {/* First in the list in both views, and independent of the
              filters: it is a way BACK, not a note, so it stays even when today has
              nothing written and no note row exists. */}
          <TodayRow date={today} entry={todayNote} active={dayLogs.has(today)} selected={selectedDay === today} onSelect={goToday} />
          {view === 'tag' ? (
            <div data-testid="journal-tag-groups">
              <p className="px-muted px-jn-empty">Notes from the last {MONTHS_SHOWN} months.</p>
              {tagGroups.length === 0 && (
                <p className="px-muted px-jn-empty" data-testid="journal-empty">
                  {filterOn ? 'No notes match these filters.' : 'No notes yet.'}
                </p>
              )}
              {tagGroups.map(([tag, list]) => (
                <div key={tag} className="px-jn-m" data-testid={`journal-group-${tag === UNTAGGED ? 'untagged' : tag}`}>
                  <div className="px-jn-mh px-jn-mh--static">
                    <span className="px-jn-mh-label">{tag === UNTAGGED ? 'Untagged' : `#${tag}`}</span>
                    <span className="px-tag px-tag--grey">{list.length} note{list.length === 1 ? '' : 's'}</span>
                  </div>
                  <div className="px-jn-days">
                    {list.map((e) => (
                      <DayRow key={e.date} item={e} selected={selectedDay === e.date} onSelect={() => setSelectedDay(e.date)} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            monthList.map((month) => (
              <MonthSection
                key={month}
                month={month}
                isOpen={expanded.has(month)}
                days={daysByMonth.get(month) ?? []}
                selectedDay={selectedDay}
                filterOn={filterOn}
                weekFormat={weekFormat}
                onToggle={() => toggle(month)}
                onSelectDay={setSelectedDay}
              />
            ))
          )}
        </div>

        <div className="px-jn-editor">
          {/* key by day so the editor re-initializes per day (J4/D3); NoteSwap
              holds the outgoing day on screen long enough to fade it out. */}
          <NoteSwap swapKey={selectedDay}>
            <DayJournalPanel key={selectedDay} date={selectedDay} ctx={ctx} />
          </NoteSwap>
        </div>
      </div>
    </section>
  );
}