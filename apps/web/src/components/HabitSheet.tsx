/**
 * One habit in the sheet beside the board: act on it, see how it is going, and
 * change it in place (each change is saved as it is made). Its name, what it
 * asks and the rules stay put while the numbers update live.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { addDays, weekStart, type IsoDate } from '@prisms/core';
import { Ic, useCommands, useNodeTree, type CommandContext } from '@prisms/ui';

import { dateText } from '../date-text';
import { CADENCE_SHORT, CADENCES, cadenceOf, hm, isDailyMode, leftBehind, minutesBetween, modeOf, PERIOD_NOUN, PERIOD_THIS, quotaTargetsOf, rateBetween, ratio, rruleFor, type Cadence, type PeriodMark } from '../habit-board';
import { LevelEditor } from './HabitComposer';
import { byClock, cadText, ClockButton, skillOf, type HabitClock } from './HabitCard';
import { Chip, Row, Seg, StartDay, startText, Stepper } from './HabitControls';
import { HabitMap } from './HabitMap';
import { Bar, HabitPent, KindTag, Ladder } from './HabitMarks';
import type { BoardEntry } from './useHabitBoard';
import { useScrollFade } from './useScrollFade';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';
import { Select } from './Select';

const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`);
/** The weeks its own map shows. */
const MAP_WEEKS = 22;

export function HabitSheet({ entry: e, entries, today, totalMinutesByDay, clock, ctx, planFocus, fillIn, onClose, togglePeriod }: {
  entry: BoardEntry;
  entries: readonly BoardEntry[];
  today: IsoDate;
  totalMinutesByDay: ReadonlyMap<IsoDate, number>;
  clock: HabitClock;
  ctx: CommandContext;
  /** Bumped to put the caret in "Plan a session". */
  planFocus: number;
  /** Just made with an earlier first day: open with its past days ready to mark. */
  fillIn: boolean;
  onClose: () => void;
  togglePeriod: (e: BoardEntry, mark: PeriodMark | null, day: IsoDate, met: boolean) => void;
}) {
  const commands = useCommands(ctx);
  const tree = useNodeTree();
  const scrollRef = useScrollFade<HTMLDivElement>(56);
  const h = e.view.habit;
  const id = e.id;
  const noun = PERIOD_NOUN[e.mode];
  const cur = e.marks.at(-1) ?? null;

  // the name commits on blur / Enter; a new habit in the sheet starts from its own name
  const [title, setTitle] = useState(h.title);
  useEffect(() => setTitle(h.title), [h.title, id]);
  const [backfill, setBackfill] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** A later first day that would leave check-offs behind, waiting for a yes. */
  const [askStart, setAskStart] = useState<IsoDate | null>(null);
  /** Its first day was just moved back: the days before are there to be marked. */
  const [movedBack, setMovedBack] = useState(false);
  useEffect(() => {
    setBackfill(fillIn);
    setConfirmDelete(false);
    setAskStart(null);
    setMovedBack(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [id, fillIn, scrollRef]);
  const historyRef = useRef<HTMLElement>(null);
  const start = e.view.startedOn;
  const saveStart = (day: IsoDate) => {
    setAskStart(null);
    setMovedBack(day < start);
    // the day it was made is the default: nothing to keep then
    update({ startsOn: day === e.view.madeOn ? null : day });
  };
  // what it asks or offers opens under the field, at the end of the sheet: bring it clear of the fade
  const startRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sc = scrollRef.current;
    const el = startRef.current;
    if ((askStart === null && !movedBack) || !sc || !el) return;
    const under = el.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 64;
    if (under > 0) sc.scrollBy({ top: under, behavior: 'smooth' });
  }, [askStart, movedBack, start, scrollRef]); // the saved day (and its note) comes a moment after the choice
  const behind = askStart === null ? 0 : leftBehind(e.view.checkedDays, start, askStart).length;
  const markDays = () => {
    setBackfill(true);
    const sc = scrollRef.current;
    const el = historyRef.current;
    if (sc && el) sc.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 24), behavior: 'smooth' });
  };

  const planRef = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState('');
  const [planWhen, setPlanWhen] = useState<'today' | 'tomorrow' | 'none'>('today');
  // Scroll the sheet's own list only: the sheet may still be easing open, and
  // scrollIntoView would also move the page (or the sheet sideways) to reach it.
  useEffect(() => {
    const sc = scrollRef.current;
    const el = planRef.current;
    if (planFocus <= 0 || !sc || !el) return;
    const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - sc.clientHeight / 2;
    sc.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    el.focus({ preventScroll: true });
  }, [planFocus, scrollRef]);

  const update = (patch: Parameters<typeof commands.updateHabit>[1]) => void commands.updateHabit(id, patch);
  const saveTitle = () => {
    const t = title.trim();
    if (t && t !== h.title) update({ title: t });
    else setTitle(h.title);
  };
  const setCadence = (c: Cadence) => {
    const mode = modeOf(c, c === 'day' && h.streak_mode === 'perfect_planned');
    if (mode !== h.streak_mode) update({ streakMode: mode, rrule: rruleFor(mode) });
  };

  const r4 = ratio(rateBetween(e.marks, addDays(today, -27), today));
  const week = minutesBetween(e.history, addDays(today, -6), today);
  const skill = e.kind === 'skill' ? skillOf(e, today) : null;
  const targets = useMemo(() => (e.kind === 'time' ? quotaTargetsOf(tree, h.vision_id) : []), [tree, h.vision_id, e.kind]);
  const vision = tree.byId.get(h.vision_id);
  const tasks = clock.tasksFor(e);
  const currentDay = e.met ? (isDailyMode(e.mode) ? today : (cur?.doneOn ?? today)) : today;
  const clocked = e.met && (e.quota !== null || byClock(e, currentDay));

  async function addSession() {
    const t = plan.trim();
    if (!t) return;
    const due = planWhen === 'today' ? today : planWhen === 'tomorrow' ? addDays(today, 1) : null;
    await commands.createHabitTask({ habitId: id, title: t, dueDate: due });
    setPlan('');
  }

  // the act row: the current period, and the one thing to do about it
  let act;
  if (e.kind === 'time' && e.view.quota) {
    act = (
      <>
        <HabitPent state={e.progress} size={26} hex={e.hex} />
        <div className="px-hb-grow">
          <span className="px-hb-act-t"><b>{hm(e.view.quota.minutes)}</b> of {hm(e.view.quota.quotaMinutes)} {PERIOD_THIS[e.mode]}</span>
          <Bar fill={e.progress} ok={e.met} />
        </div>
        <ClockButton entry={e} clock={clock} />
      </>
    );
  } else {
    const check = (
      <button
        type="button"
        className="px-hb-hk px-hb-hk--lg"
        aria-pressed={e.met}
        disabled={clocked}
        title={clocked ? 'Met by the clock' : e.met ? 'Done. Click to take it back' : 'Mark it done'}
        data-testid="sheet-check"
        onClick={() => togglePeriod(e, cur?.current ? cur : null, e.met ? currentDay : today, e.met)}
      >
        <HabitPent state={e.progress} size={24} hex={e.hex} today />
      </button>
    );
    const line = e.met ? <><b>Done</b> {PERIOD_THIS[e.mode]}</> : e.target ? <><b>{hm(e.view.todayMinutes)}</b> of {e.target} min today</> : <><b>Not yet</b> {PERIOD_THIS[e.mode]}</>;
    act = (
      <>
        {check}
        <div className="px-hb-grow">
          <span className="px-hb-act-t">{line}</span>
          {e.target !== null && <Bar fill={e.progress} ok={e.met} />}
        </div>
        {e.target !== null || e.kind === 'skill' ? (
          <ClockButton entry={e} clock={clock} />
        ) : (
          <button type="button" className={`px-btn px-btn--sm${e.met ? '' : ' px-btn--primary'}`} disabled={clocked} onClick={() => togglePeriod(e, cur?.current ? cur : null, e.met ? currentDay : today, e.met)}>
            {e.met ? 'Undo' : `Mark done ${PERIOD_THIS[e.mode]}`}
          </button>
        )}
      </>
    );
  }

  // a time goal's last periods, against the goal
  let periods = null;
  if (e.kind === 'time' && e.quota !== null) {
    const ps = e.marks.slice(-10);
    const top = Math.max(e.quota * 1.25, ...ps.map((p) => p.minutes));
    periods = (
      <section className="px-hb-sheet-sec">
        <header><span className="px-hb-eyebrow">Last {ps.length} {noun}s</span></header>
        <div className="px-hb-bars">
          {ps.map((p) => (
            <div key={p.start} title={`${p.start} · ${hm(p.minutes)}`}>
              <i className={p.met ? 'px-hb-bars-ok' : undefined} style={{ height: Math.max(3, (p.minutes / top) * 56) }} />
              <span>{isDailyMode(e.mode) ? dateText(new Date(`${p.start}T12:00:00Z`), undefined, { weekday: 'narrow', timeZone: 'UTC' }) : `${Number(p.start.slice(8, 10))}/${Number(p.start.slice(5, 7))}`}</span>
            </div>
          ))}
          <div className="px-hb-bars-goal" style={{ bottom: 18 + (e.quota / top) * 56 }}><span>goal {hm(e.quota)}</span></div>
        </div>
      </section>
    );
  }

  return (
    <div className="px-hb-sheet-scroll" ref={scrollRef} data-testid="habit-sheet">
      <div className="px-hb-det">
        <div className="px-hb-det-head">
          <VisionMark hex={e.hex} />
          <div className="px-hb-det-tw">
            <input
              className="px-hb-det-title"
              value={title}
              aria-label="Name"
              data-testid="edit-title"
              maxLength={80}
              onChange={(ev) => setTitle(ev.target.value)}
              onBlur={saveTitle}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter') ev.currentTarget.blur();
                if (ev.key === 'Escape') {
                  setTitle(h.title);
                  ev.stopPropagation();
                }
              }}
            />
            <div className="px-hb-det-meta"><KindTag kind={e.kind} /><span>{cadText(e)}</span></div>
          </div>
          <button type="button" className="px-btn px-btn--ghost px-btn--icon" aria-label="Close" title="Close (Esc)" data-testid="habit-sheet-close" onClick={onClose}>
            <Ic name="x" />
          </button>
        </div>

        <div className="px-hb-act">{act}</div>

        <div className="px-hb-det-stats">
          <div><b><Ic name="flame" />{e.view.streak.current}</b><span>streak · {noun}s</span></div>
          <div><b>{e.view.streak.longest}</b><span>best streak</span></div>
          <div><b>{pct(r4)}</b><span>met · 4 weeks</span></div>
          <div><b>{week ? hm(week) : '—'}</b><span>clocked · 7 days</span></div>
        </div>

        {skill && (
          <section className="px-hb-sheet-sec">
            <header>
              <span className="px-hb-eyebrow">Levels</span>
              <span className="px-hb-grow" />
              <span className="px-hb-proj"><b>{skill.hours.toFixed(1)}h</b> practiced{skill.mastery !== null ? ` · ${Math.round(skill.mastery * 100)}% to mastery` : ''}</span>
            </header>
            {h.level_thresholds_hours.length > 0 && <Ladder levels={h.level_thresholds_hours} hours={skill.hours} />}
            <span className="px-hb-proj">
              {skill.next === null ? (
                h.level_thresholds_hours.length > 0 ? <><b>Every level is in.</b></> : 'Add levels below to climb toward mastery.'
              ) : skill.weeks !== null ? (
                <>At your pace of <b>{skill.pace.toFixed(1)}h a week</b>, level {skill.level + 1} comes in about <b>{skill.weeks} week{skill.weeks === 1 ? '' : 's'}</b>.</>
              ) : (
                <>Level {skill.level + 1} comes at <b>{skill.next}h</b>. Practice clocked on its sessions counts.</>
              )}
            </span>
          </section>
        )}
        {periods}

        <section className="px-hb-sheet-sec" ref={historyRef}>
          <header>
            <span className="px-hb-eyebrow">History</span>
            <span className="px-hb-grow" />
            {e.kind !== 'time' && (
              <Chip pressed={backfill} testId="sheet-backfill" onClick={() => setBackfill((b) => !b)}>
                <Ic name="cal" />
                Edit past days
              </Chip>
            )}
          </header>
          <HabitMap
            entries={entries}
            pick={e}
            weeks={MAP_WEEKS}
            maxCell={16}
            today={today}
            totalMinutesByDay={totalMinutesByDay}
            idPrefix="sheet"
            onToggle={backfill ? (date, done) => togglePeriod(e, null, date, done) : undefined}
          />
        </section>

        <section className="px-hb-sheet-sec">
          <header>
            <span className="px-hb-eyebrow">{e.kind === 'time' ? `${tr('Open tasks in ')}${e.view.quota?.nodeTitle ?? 'it'}` : 'Sessions'}</span>
            <span className="px-hb-grow" />
            <span className="px-hb-note">{e.kind === 'time' ? 'Clocked time on these counts' : tr('Its tasks; clocked time is practice')}</span>
          </header>
          <ul className="px-hb-sess" data-testid="habit-tasks">
            {tasks.length === 0 && <li className="px-hb-note">{e.kind === 'time' ? 'Nothing open in it right now.' : tr('No sessions planned. Plan one and it shows in your tasks.')}</li>}
            {tasks.slice(0, 12).map((t) => (
              <li key={t.task.id}>
                <button type="button" className="px-hb-hk" title="Done" aria-label={`Check off ${t.task.title}`} data-testid={`habit-task-check-${t.task.id}`} onClick={() => void commands.checkOff(t.task.id)}>
                  <HabitPent state={0} size={15} hex={e.hex} />
                </button>
                <span className="px-hb-ellip">{t.task.title}</span>
                {t.task.due_date && <span className="px-hb-note">{t.task.due_date === today ? 'today' : t.task.due_date}</span>}
                <button type="button" className="px-hb-run px-hb-run--ico" title="Start now" aria-label={`Start ${t.task.title}`} disabled={clock.onBreak || !!t.openEntryId} onClick={() => void clock.start(e, t.task.id)}>
                  <Ic name="play" />
                </button>
              </li>
            ))}
          </ul>
          {e.kind !== 'time' && (
            <label className="px-hb-sess-add">
              <Ic name="plus" />
              <input
                ref={planRef}
                value={plan}
                placeholder="Plan a session…"
                data-testid="habit-plan"
                onChange={(ev) => setPlan(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') {
                    ev.preventDefault();
                    void addSession();
                  }
                }}
              />
              <Select className="px-select" value={planWhen} aria-label="When" onChange={(ev) => setPlanWhen(ev.target.value as typeof planWhen)}>
                <option value="today">Today</option>
                <option value="tomorrow">Tomorrow</option>
                <option value="none">No date</option>
              </Select>
            </label>
          )}
        </section>

        <section className="px-hb-sheet-sec">
          <header><span className="px-hb-eyebrow">Rules</span></header>
          <div className="px-hb-rows">
            <Row label="For">
              <span className="px-hb-for">
                {vision && <VisionMark hex={e.hex} />}
                {vision?.title ?? '—'}
              </span>
            </Row>
            {e.kind === 'time' && e.quota !== null && h.quota_node_id ? (
              <>
                <Row label="Goal">
                  <Stepper
                    value={Math.round((e.quota / 60) * 100) / 100}
                    step={0.5}
                    min={0.5}
                    decimals={2}
                    unit="hours"
                    label="hours"
                    testId="edit-quota-hours"
                    onChange={(hours) => update({ quota: { nodeId: h.quota_node_id!, minutes: Math.max(1, Math.round(hours * 60)) } })}
                  />
                  <Seg label="Every" value={cadenceOf(e.mode)} testId="edit-quota-cad" options={[['day', 'a day'], ['week', 'a week'], ['month', 'a month']] as const} onChange={setCadence} />
                </Row>
                <Row label="Counted on">
                  {targets.map((t) => (
                    <Chip key={t.id} pressed={h.quota_node_id === t.id} testId={`edit-quota-node-${t.id}`} onClick={() => update({ quota: { nodeId: t.id, minutes: e.quota! } })}>
                      {t.whole ? <VisionMark hex={e.hex} /> : <Ic name="layers" />}
                      {t.title}
                      {t.whole && <small>{tr('whole vision')}</small>}
                    </Chip>
                  ))}
                </Row>
              </>
            ) : (
              <>
                <Row label="How often">
                  <Seg label="How often" value={cadenceOf(e.mode)} testId="edit-mode" options={CADENCES.map((c) => [c, CADENCE_SHORT[c]] as const)} onChange={setCadence} />
                </Row>
                <Row label="Done when">
                  <Seg
                    label="Done when"
                    value={e.target !== null ? 'target' : 'check'}
                    testId="edit-done"
                    options={[['check', e.kind === 'skill' ? 'Any practice' : 'Checked off'], ['target', 'After…']] as const}
                    onChange={(v) => update({ dailyTargetMinutes: v === 'target' ? (h.daily_target_minutes ?? 10) : null })}
                  />
                  {e.target !== null && <Stepper value={e.target} step={5} min={1} unit="min" label="minutes" testId="edit-target" onChange={(m) => update({ dailyTargetMinutes: m })} />}
                </Row>
                {e.kind === 'skill' && (
                  <>
                    <Row label="Mastery at">
                      <Stepper value={h.mastery_target_hours ?? 100} step={10} min={1} unit="hours" label="mastery hours" testId="edit-mastery" onChange={(m) => update({ masteryTargetHours: m })} />
                    </Row>
                    <Row label="Levels">
                      <LevelEditor levels={h.level_thresholds_hours} mastery={h.mastery_target_hours ?? 100} onChange={(next) => update({ levelThresholdsHours: next })} />
                    </Row>
                  </>
                )}
                {e.kind === 'habit' && isDailyMode(e.mode) && (
                  <Row label="Strict">
                    <button
                      type="button"
                      className={`px-switch${h.streak_mode === 'perfect_planned' ? ' px-switch--on' : ''}`}
                      aria-pressed={h.streak_mode === 'perfect_planned'}
                      data-testid="edit-strict"
                      onClick={() => {
                        const mode = h.streak_mode === 'perfect_planned' ? 'daily' : 'perfect_planned';
                        update({ streakMode: mode, rrule: rruleFor(mode) });
                      }}
                    >
                      <span className="px-switch-knob" />
                      Only count days whose planned sessions happened
                    </button>
                  </Row>
                )}
              </>
            )}
            <div ref={startRef}>
              <Row
                label="Started"
                note={
                  askStart !== null || !movedBack
                    ? undefined
                    : e.kind === 'time'
                      ? `Time clocked since ${startText(start, today)} counts.`
                      : start < addDays(weekStart(today), -7 * (MAP_WEEKS - 1))
                        ? 'Days older than the map can be marked in the Journal, on their own page.'
                        : undefined
                }
              >
                <StartDay
                  value={askStart ?? start}
                  today={today}
                  testId="edit-start"
                  onChange={(day) => {
                    if (day === start) setAskStart(null);
                    else if (day > start && leftBehind(e.view.checkedDays, start, day).length > 0) setAskStart(day);
                    else saveStart(day);
                  }}
                />
                {movedBack && askStart === null && e.kind !== 'time' && (
                  <Chip testId="edit-start-mark" onClick={markDays}>
                    <Ic name="cal" />
                    Mark the days you kept
                  </Chip>
                )}
                {askStart !== null && (
                  <div className="px-hb-danger" data-testid="edit-start-ask">
                    <span className="px-hb-note">
                      {behind} check-off{behind === 1 ? '' : 's'} before then would stop counting.
                    </span>
                    <button type="button" className="px-btn px-btn--sm" data-testid="edit-start-keep" onClick={() => setAskStart(null)}>Keep {startText(start, today)}</button>
                    <button type="button" className="px-btn px-btn--sm" data-testid="edit-start-move" onClick={() => saveStart(askStart)}>Move it</button>
                  </div>
                )}
              </Row>
            </div>
            <Row>
              <div className="px-hb-danger">
                {confirmDelete ? (
                  <>
                    <span className="px-hb-note">Delete “{h.title}” and its history?</span>
                    <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirmDelete(false)}>Keep it</button>
                    <button
                      type="button"
                      className="px-btn px-btn--sm px-btn--danger"
                      data-testid="habit-delete-confirm"
                      onClick={() => {
                        onClose();
                        void commands.deleteHabit(id);
                      }}
                    >
                      <Ic name="trash" />
                      Delete
                    </button>
                  </>
                ) : (
                  <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid={`habit-delete-${id}`} onClick={() => setConfirmDelete(true)}>
                    <Ic name="trash" />
                    Delete
                  </button>
                )}
              </div>
            </Row>
          </div>
        </section>
      </div>
    </div>
  );
}
