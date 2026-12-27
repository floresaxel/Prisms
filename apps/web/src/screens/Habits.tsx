/**
 * Habits & Skills, as a scoreboard (§1.2, §7.2): the numbers first — today, the
 * completion rate over the picked range with its trend, streaks, and the time
 * put in — then the consistency map with the few habits most worth a look (each
 * with a fix you can press), then every habit and time goal as a card, and the
 * skills with their level ladders. A card opens its habit in a sheet that takes
 * its room from the page; New opens the composer. Every value is computed live
 * in core from local facts, so a running timer fills its card as it goes.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { asEpochMillis, type Instant, type IsoDate } from '@prisms/core';
import { Ic, Modal, useCommands, useHabitsHydrated, usePrismsData, type CommandContext } from '@prisms/ui';

import { HabitCard, useHabitClock, type CardActions } from '../components/HabitCard';
import { HabitComposer, KIND_ICON, TEMPLATES, type ComposerOpen, type CreateHabitInput } from '../components/HabitComposer';
import { HabitMap } from '../components/HabitMap';
import { Delta, Flame, HabitPent, KIND_LABEL, Sparkline } from '../components/HabitMarks';
import { HabitSheet } from '../components/HabitSheet';
import { habitSheetSwap } from '../components/habitSheetSwap';
import { PageActions, PageHead } from '../components/PageHead';
import { dayLabel, useCheckedLine } from '../components/useCheckedAt';
import { mapWeeksFor, useHabitBoard, type BoardEntry } from '../components/useHabitBoard';
import { VisionMark } from '../components/VisionMark';
import { attention, BOARD_RANGES, hm, PERIOD_NOUN, rruleFor, type Attention, type BoardRange } from '../habit-board';

type Filter = 'all' | 'todo' | 'done';
const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`);
const PER: Record<string, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };

/** Ticks every minute, every 15 s while a timer runs (a card fills as it goes). */
function useNow(): Instant {
  const { mappedTimeEntries } = usePrismsData();
  const running = useMemo(() => mappedTimeEntries.some((e) => e.ended_at === null && e.deleted_at === null), [mappedTimeEntries]);
  const [now, setNow] = useState<Instant>(asEpochMillis(Date.now()));
  useEffect(() => {
    const tick = () => setNow(asEpochMillis(Date.now()));
    if (running) {
      tick();
      const t = setInterval(tick, 15_000);
      return () => clearInterval(t);
    }
    let interval: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, [running]);
  return now;
}

/**
 * A card whose height follows its content's with a glide (the CSS transition on its
 * class), so it grows and shrinks instead of jumping: a range switch, a picked habit,
 * a window that narrows until "Worth a look" drops below the map. The first height
 * lands without one.
 */
function GlideCard({ className, innerClassName, testId, children }: { className: string; innerClassName: string; testId: string; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    let first = true;
    const ro = new ResizeObserver(() => {
      const h = `${i.offsetHeight}px`;
      if (o.style.height === h) return;
      if (first) {
        o.style.transition = 'none';
        o.style.height = h;
        void o.offsetHeight;
        o.style.transition = '';
        first = false;
        return;
      }
      o.style.height = h;
    });
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <div className={className} ref={outer} data-testid={testId}>
      <div className={innerClassName} ref={inner}>
        {children}
      </div>
    </div>
  );
}

export function Habits({ ctx }: { ctx: CommandContext }) {
  const now = useNow();
  const [range, setRange] = useState<BoardRange>('4w');
  const { today, entries, summary, totalMinutesByDay } = useHabitBoard(now, range);
  const hydrated = useHabitsHydrated();
  const commands = useCommands(ctx);
  const clock = useHabitClock(now, ctx);

  const [filter, setFilter] = useState<Filter>('all');
  const [pickId, setPickId] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [planFocus, setPlanFocus] = useState(0);
  const [composer, setComposer] = useState<ComposerOpen | null>(null);
  const [newMenu, setNewMenu] = useState(false);
  const newRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** The sheet as laid out: it follows `selId` through habitSheetSwap, which glides the page. */
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetGoal = useRef(false);

  const pick = entries.find((e) => e.id === pickId) ?? null;
  const sel = entries.find((e) => e.id === selId) ?? null;
  // the sheet keeps showing its habit while it closes
  const shown = useRef<BoardEntry | null>(null);
  if (sel) shown.current = sel;
  // a habit that was on the board and is gone (deleted elsewhere) closes its sheet;
  // one just created is not on it yet, and opens as soon as it is
  useEffect(() => {
    if (selId && !sel && shown.current?.id === selId) setSelId(null);
  }, [selId, sel]);

  const open = useCallback((id: string) => setSelId((cur) => (cur === id ? null : id)), []);
  const close = useCallback(() => setSelId(null), []);
  // Escape closes the sheet, unless a dialog is open over the page
  useEffect(() => {
    if (!selId) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || document.querySelector('.px-scrim')) return;
      const t = ev.target as HTMLElement | null;
      if (t?.closest('input, textarea, select')) return;
      setSelId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selId]);
  // open or close the sheet; the opened card stays in view, as part of the same movement
  const selKey = sel?.id ?? null;
  useEffect(() => {
    const show = (behavior: ScrollBehavior) => {
      if (selKey) bodyRef.current?.querySelector(`[data-testid="habit-card-${selKey}"]`)?.scrollIntoView({ block: 'nearest', behavior });
    };
    const goal = selKey !== null;
    if (goal === sheetGoal.current) {
      show('smooth'); // another habit in the open sheet
      return;
    }
    sheetGoal.current = goal;
    // out of React's commit: the swap flushes its own
    queueMicrotask(() => habitSheetSwap(bodyRef.current, () => setSheetOpen(goal), () => show('instant')));
  }, [selKey]);
  useEffect(() => {
    if (!newMenu) return;
    const away = (ev: PointerEvent) => {
      if (!newRef.current?.contains(ev.target as Node)) setNewMenu(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [newMenu]);

  const checkedLine = useCheckedLine();
  /** A take-back that reaches a day other than today, waiting for a yes. */
  const [askUndo, setAskUndo] = useState<{ entry: BoardEntry; days: IsoDate[] } | null>(null);
  const uncheck = useCallback(
    (e: BoardEntry, days: readonly IsoDate[]) => {
      for (const d of days) void commands.uncheckHabit({ habitId: e.id, occurrenceDate: d });
    },
    [commands],
  );
  /**
   * Check off `day`; or, when the period is met, take back every check-off that met it (not what
   * the clock met). Taking back any day but today asks first; returns true when it asked.
   */
  const togglePeriod = useCallback<CardActions['togglePeriod']>(
    (e, mark, day, met) => {
      if (!met) {
        void commands.checkOffHabit({ habitId: e.id, occurrenceDate: day });
        return false;
      }
      const found: IsoDate[] = [];
      const inMark = (d: IsoDate) => (mark ? d >= mark.start && d <= mark.end : d === day);
      for (const d of e.history.days) if (d.done && inMark(d.date)) found.push(d.date);
      const days = found.length ? found : [day];
      if (days.some((d) => d !== today)) {
        setAskUndo({ entry: e, days });
        return true;
      }
      uncheck(e, days);
      return false;
    },
    [commands, today, uncheck],
  );
  const actions = useMemo<CardActions>(() => ({ open, togglePeriod }), [open, togglePeriod]);

  async function create(input: CreateHabitInput) {
    const id = await commands.createHabit({ ...input, rrule: rruleFor(input.streakMode) });
    setComposer(null);
    setSelId(id);
  }

  const worth = useMemo(
    () => attention(entries.map((e) => ({ habitId: e.id, mode: e.mode, marks: e.marks, history: e.history, target: e.target, quota: e.quota })), today),
    [entries, today],
  );
  function fix(a: Attention) {
    const e = entries.find((x) => x.id === a.habitId);
    if (!e) return;
    const h = e.view.habit;
    if (a.fix.kind === 'quota' && h.quota_node_id) void commands.updateHabit(e.id, { quota: { nodeId: h.quota_node_id, minutes: a.fix.minutes } });
    else if (a.fix.kind === 'target') void commands.updateHabit(e.id, { dailyTargetMinutes: a.fix.minutes });
    else {
      setSelId(e.id);
      setPlanFocus((n) => n + 1);
    }
  }
  const fixLabel = (a: Attention, e: BoardEntry) =>
    a.fix.kind === 'quota' ? `Set the goal to ${hm(a.fix.minutes)} ${PER[PERIOD_NOUN[e.mode]]}` : a.fix.kind === 'target' ? `Lower it to ${a.fix.minutes} min a day` : e.kind === 'time' ? 'Open it' : 'Plan a session';

  const rangeLabel = BOARD_RANGES.find((r) => r.key === range)!.label.toLowerCase();
  const isOk = (e: BoardEntry) => e.met;
  const listed = entries.filter((e) => (filter === 'todo' ? !isOk(e) : filter === 'done' ? isOk(e) : true));
  const habits = listed.filter((e) => e.kind !== 'skill');
  const skills = listed.filter((e) => e.kind === 'skill');
  const sheetEntry = sel ?? shown.current;

  const dateLine = new Date(`${today}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  const timeTotal = summary.byHabit.reduce((s, x) => s + x.minutes, 0) || 1;

  return (
    <section className={`px-hb${sheetOpen ? ' px-hb--sheet' : ''}`}>
      <PageHead>
        <h1>Habits &amp; Skills</h1>
        <span className="px-page-sub" data-testid="habit-summary">
          {entries.length === 0 ? (hydrated ? 'Nothing tracked yet' : '') : <>{dateLine} · <b>{summary.todo ? `${summary.todo} still to do` : 'everything done'}</b></>}
        </span>
        <PageActions>
          {entries.length > 0 && (
            <div className="px-seg" role="radiogroup" aria-label="Range">
              {BOARD_RANGES.map((r) => (
                <button key={r.key} type="button" role="radio" aria-checked={r.key === range} className={`px-seg-btn${r.key === range ? ' px-seg-btn--on' : ''}`} data-testid={`habit-range-${r.key}`} onClick={() => setRange(r.key)}>
                  {r.label}
                </button>
              ))}
            </div>
          )}
          <span className="px-menu px-hb-split" ref={newRef}>
            <button type="button" className="px-btn px-btn--primary" data-testid="habit-new" onClick={() => setComposer({ kind: 'habit' })}>
              <Ic name="plus" />
              New
            </button>
            <button type="button" className="px-btn px-btn--primary" aria-label="New…" aria-haspopup="menu" aria-expanded={newMenu} data-testid="habit-new-menu" onClick={() => setNewMenu((o) => !o)}>
              <Ic name="chevd" />
            </button>
            {newMenu && (
              <div className="px-menu-pop" role="menu">
                {(['habit', 'time', 'skill'] as const).map((k) => (
                  <button key={k} type="button" role="menuitem" className="px-menu-item" data-testid={`habit-new-${k}`} onClick={() => { setNewMenu(false); setComposer({ kind: k }); }}>
                    <Ic name={KIND_ICON[k]} />
                    New {KIND_LABEL[k].toLowerCase()}
                  </button>
                ))}
                <div className="px-menu-sep" />
                {TEMPLATES.slice(0, 4).map((t, i) => (
                  <button key={t.label} type="button" role="menuitem" className="px-menu-item" onClick={() => { setNewMenu(false); setComposer({ kind: t.draft.kind, template: i }); }}>
                    <Ic name="wand" />
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          </span>
        </PageActions>
      </PageHead>

      <div className="px-hb-body" ref={bodyRef}>
        <div className="px-hb-main">
          {entries.length === 0 ? (
            hydrated ? (
              <div className="px-hb-empty" data-testid="habits-empty">
                <HabitPent state={0} size={40} />
                <h3>Start a habit, a time goal or a skill</h3>
                <p>Habits are things you do. Time goals count the hours you clock. Skills climb through levels as you practice. Pick one to start from, or start blank.</p>
                <div className="px-hb-empty-tpls">
                  {TEMPLATES.slice(0, 4).map((t, i) => (
                    <button key={t.label} type="button" className="px-hb-empty-tpl" data-testid={`habit-empty-tpl-${i}`} onClick={() => setComposer({ kind: t.draft.kind, template: i })}>
                      <Ic name={KIND_ICON[t.draft.kind]} />
                      <span><b>{t.label}</b><span>{KIND_LABEL[t.draft.kind]}</span></span>
                    </button>
                  ))}
                </div>
                <button type="button" className="px-btn px-btn--primary" data-testid="habit-empty-blank" onClick={() => setComposer({ kind: 'habit' })}>
                  <Ic name="plus" />
                  Start blank
                </button>
              </div>
            ) : (
              <div className="px-muted" data-testid="habits">Loading…</div>
            )
          ) : (
            <>
              <div className="px-hb-kpis" aria-label="How it is going">
                <div className="px-card px-hb-tile" data-testid="habit-kpi-today">
                  <span className="px-hb-tile-k"><Ic name="sun" />Today</span>
                  <div className="px-hb-today">
                    <HabitPent state={summary.daily.n ? summary.daily.done / summary.daily.n : 0} size={34} />
                    <div>
                      <div className="px-hb-tile-v">
                        {summary.daily.n ? summary.daily.done : entries.length - summary.todo}
                        <small>of {summary.daily.n || entries.length} {summary.daily.n ? 'daily done' : 'done'}</small>
                      </div>
                      <div className="px-hb-tile-sub">
                        {summary.open.length ? (
                          <>{summary.open.length} longer goal{summary.open.length === 1 ? '' : 's'} still open: <b>{summary.open.map((e) => e.view.habit.title).join(', ')}</b></>
                        ) : entries.length > summary.daily.n ? (
                          'Every weekly and monthly goal is in'
                        ) : summary.daily.n > summary.daily.done ? (
                          `${summary.daily.n - summary.daily.done} to go before the day is out`
                        ) : (
                          'Everything is done today'
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                <div className="px-card px-hb-tile" data-testid="habit-kpi-rate">
                  <span className="px-hb-tile-k"><Ic name="trend" />Completion · {rangeLabel}</span>
                  <div className="px-hb-tile-v" data-testid="habit-review-rate">
                    {pct(summary.rate)} <Delta now={summary.rate} prev={summary.prevRate} />
                  </div>
                  <div className="px-hb-tile-sub">{summary.met} of {summary.due} goals met</div>
                  <div className="px-hb-tile-spark" title={range === 'week' ? 'Each day this week' : 'Each week'}>
                    <Sparkline values={summary.series} />
                  </div>
                </div>
                <div className="px-card px-hb-tile" data-testid="habit-kpi-streak">
                  <span className="px-hb-tile-k"><Ic name="flame" />Streaks</span>
                  <div className="px-hb-tile-v" data-testid="habit-review-streak">
                    <Flame n={summary.top?.view.streak.current ?? 0} big />
                    {summary.top && summary.top.view.streak.current > 0 && <small>{summary.top.view.habit.title}</small>}
                  </div>
                  <div className="px-hb-tile-sub">
                    {summary.onStreak} on a streak of 3+ · best ever <b>{summary.bestEver}</b>
                  </div>
                </div>
                <div className="px-card px-hb-tile" data-testid="habit-kpi-time">
                  <span className="px-hb-tile-k"><Ic name="clock" />Time put in · {rangeLabel}</span>
                  <div className="px-hb-tile-v" data-testid="habit-review-time">
                    {hm(summary.minutes)} <Delta now={summary.minutes} prev={summary.prevMinutes} unit="%" />
                  </div>
                  <div className="px-hb-stack" title={summary.byHabit.map((x) => `${x.entry.view.habit.title} ${hm(x.minutes)}`).join(' · ')}>
                    {summary.byHabit.map((x) => <i key={x.entry.id} style={{ width: `${(x.minutes / timeTotal) * 100}%`, background: x.entry.hex }} />)}
                  </div>
                  <div className="px-hb-tile-sub">
                    {summary.byHabit.length === 0
                      ? 'Nothing clocked in this range'
                      : summary.byHabit.slice(0, 3).map((x, i) => (
                          <span key={x.entry.id}>{i > 0 && ' · '}{x.entry.view.habit.title} <b>{hm(x.minutes)}</b></span>
                        ))}
                  </div>
                </div>
              </div>

              <GlideCard className="px-card px-hb-cons-card" innerClassName="px-hb-cons" testId="habit-review">
                <div className="px-hb-cons-main">
                  <div className="px-hb-cons-h">
                    <h2>Consistency</h2>
                    <small>
                      {pick
                        ? `${pick.view.habit.title} · ${pick.kind === 'time' ? 'darker = closer to the goal' : 'click a day to fix it'}`
                        : 'Daily habits, each day · darker = more done'}
                    </small>
                  </div>
                  <div className="px-hb-picks" role="group" aria-label="Habit">
                    <button type="button" className="px-hb-chip" aria-pressed={!pick} data-testid="habit-pick-all" onClick={() => setPickId(null)}>All daily habits</button>
                    {entries.map((e) => (
                      <button key={e.id} type="button" className="px-hb-chip" aria-pressed={pick?.id === e.id} data-testid={`habit-pick-${e.id}`} onClick={() => setPickId(e.id)}>
                        <VisionMark hex={e.hex} />
                        {e.view.habit.title}
                      </button>
                    ))}
                  </div>
                  <HabitMap
                    entries={entries}
                    pick={pick}
                    weeks={mapWeeksFor(range)}
                    today={today}
                    totalMinutesByDay={totalMinutesByDay}
                    onToggle={pick && pick.kind !== 'time' ? (date, done) => togglePeriod(pick, null, date, done) : undefined}
                  />
                </div>
                <div className="px-hb-att" data-testid="habit-attention">
                  <h3><Ic name="target" />Worth a look</h3>
                  {worth.length === 0 ? (
                    <div className="px-hb-att-ok"><HabitPent state={1} size={16} hex="var(--px-green)" />Everything is on track this month.</div>
                  ) : (
                    worth.map((a) => {
                      const e = entries.find((x) => x.id === a.habitId)!;
                      return (
                        <div key={a.habitId} className="px-hb-att-row" data-testid={`habit-att-${a.habitId}`}>
                          <div className="px-hb-att-t">
                            <VisionMark hex={e.hex} />
                            <button type="button" onClick={() => open(e.id)}>{e.view.habit.title}</button>
                            <span className="px-hb-att-pct">{pct(a.rate)}</span>
                          </div>
                          <p>{a.why}</p>
                          <button type="button" className="px-btn px-btn--sm" data-testid={`habit-fix-${a.habitId}`} onClick={() => fix(a)}>
                            <Ic name="wand" />
                            {fixLabel(a, e)}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </GlideCard>

              <div className="px-hb-sec">
                <h2>Habits &amp; time goals</h2>
                <small>{habits.length}</small>
                <span className="px-hb-grow" />
                <div className="px-seg px-seg--sm" role="radiogroup" aria-label="Show">
                  {(
                    [
                      ['all', `All ${entries.length}`],
                      ['todo', `To do ${summary.todo}`],
                      ['done', `Done ${entries.length - summary.todo}`],
                    ] as const
                  ).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={filter === k} className={`px-seg-btn${filter === k ? ' px-seg-btn--on' : ''}`} data-testid={`habit-filter-${k}`} onClick={() => setFilter(k)}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>
              <ul className="px-hb-grid" data-testid="habits">
                {habits.map((e) => (
                  <HabitCard key={e.id} entry={e} today={today} clock={clock} selected={selId === e.id} actions={actions} />
                ))}
                {filter !== 'done' && (
                  <li className="px-hb-newcard">
                    <button type="button" data-testid="habit-new-card" onClick={() => setComposer({ kind: 'habit' })}>
                      <Ic name="plus" />
                      <b>New habit or time goal</b>
                      <span>Pick from a template or start blank</span>
                    </button>
                  </li>
                )}
              </ul>

              {(skills.length > 0 || filter === 'all') && (
                <>
                  <div className="px-hb-sec">
                    <h2>Skills</h2>
                    <small>{skills.length}</small>
                  </div>
                  <ul className="px-hb-grid" data-testid="skills">
                    {skills.map((e) => (
                      <HabitCard key={e.id} entry={e} today={today} clock={clock} selected={selId === e.id} actions={actions} />
                    ))}
                    {filter !== 'done' && (
                      <li className="px-hb-newcard">
                        <button type="button" data-testid="habit-new-skill" onClick={() => setComposer({ kind: 'skill' })}>
                          <Ic name="ladder" />
                          <b>New skill</b>
                          <span>Practice hours toward levels and mastery</span>
                        </button>
                      </li>
                    )}
                  </ul>
                </>
              )}
            </>
          )}
        </div>

        <aside className="px-hb-sheet" aria-label="Habit" aria-hidden={!sel} inert={!sel}>
          <div className="px-card px-hb-sheet-in">
            {sheetEntry && (
              <HabitSheet
                entry={sheetEntry}
                entries={entries}
                today={today}
                totalMinutesByDay={totalMinutesByDay}
                clock={clock}
                ctx={ctx}
                planFocus={planFocus}
                onClose={close}
                togglePeriod={togglePeriod}
              />
            )}
          </div>
        </aside>
      </div>

      <HabitComposer open={composer} onClose={() => setComposer(null)} onCreate={create} />

      <Modal
        open={askUndo !== null}
        title={askUndo ? `Take back ${askUndo.entry.view.habit.title}?` : undefined}
        onClose={() => setAskUndo(null)}
        actions={
          <>
            <button type="button" className="px-btn" data-testid="habit-undo-cancel" onClick={() => setAskUndo(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="px-btn px-btn--danger"
              data-testid="habit-undo-confirm"
              onClick={() => {
                if (askUndo) uncheck(askUndo.entry, askUndo.days);
                setAskUndo(null);
              }}
            >
              Take it back
            </button>
          </>
        }
      >
        {askUndo && (
          <div data-testid="habit-undo-dialog">
            <p style={{ marginTop: 0 }}>
              {askUndo.days.length === 1 ? 'This removes the check-off of a day before today:' : `This removes ${askUndo.days.length} check-offs, not just today's:`}
            </p>
            <ul style={{ margin: '0 0 12px', paddingLeft: 18 }}>
              {askUndo.days.map((d) => {
                const at = askUndo.entry.history.days.find((x) => x.date === d)?.checkedAt;
                return (
                  <li key={d}>
                    <b>{d === today ? 'Today' : dayLabel(d)}</b>
                    {at ? ` · ${checkedLine(at, d).replace(/^C/, 'c')}` : ''}
                  </li>
                );
              })}
            </ul>
            <p className="px-muted" style={{ marginBottom: 0 }}>
              Its streak and completion rate are counted again without {askUndo.days.length === 1 ? 'it' : 'them'}.
            </p>
          </div>
        )}
      </Modal>
    </section>
  );
}
