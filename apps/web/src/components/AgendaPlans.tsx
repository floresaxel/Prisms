/**
 * The Agenda one step back (agenda-planner.tsx holds the state): the week as a card
 * among its saved plans, the bar while one of them is open full size, and what the
 * rail says then. The marks are the app's pentagon with the plan's letter in it,
 * filled for the plan in use.
 */
import { asEpochMillis, bucketDate, localInstant } from '@prisms/core';
import { Ic, type AgendaBlock } from '@prisms/ui';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';

import { fmtDuration, dayHours, isBlockedOff, weekdayLongOf, weekdayOf } from '../agenda-days';
import { laneLayout } from '../agenda-fit';
import { planSummary, projectCalendar, projectPlan, type AgendaPlan, type PlacedTask, type PlanStart, type PlanWorld, type Projection } from '../agenda-plans';
import type { AgendaPlanner } from '../agenda-planner';
import { tr } from '../terms';
import { AnchorPop } from './AnchorPop';
import { PENTAGON_VERTICES } from './pentagon';
import { useScrollFade } from './useScrollFade';

const MIN = 60_000;
const MARK_PATH = `M${PENTAGON_VERTICES.map(([x, y]) => `${(12 + x * 10.6).toFixed(2)} ${(12.9 + y * 10.6).toFixed(2)}`).join('L')}Z`;

/** A plan's letter in the app's pentagon: filled while the plan is in use. */
export const PlanMark = memo(function PlanMark({ letter, on, size = 20 }: { letter: string; on: boolean; size?: number }) {
  return (
    <span className={`px-pl-mark${on ? ' px-pl-mark--on' : ''}`} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 24 24">
        <path d={MARK_PATH} />
        <text x="12" y="17">{letter}</text>
      </svg>
    </span>
  );
});

/** The icons the app's own set has none for: a copy, an empty sheet, one up. */
const Line = ({ d }: { d: string }) => (
  <svg className="px-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const COPY = 'M9 9h11v11H9zM5 15H4V4h11v1';
const SHEET = 'M4 4h16v16H4z';
const UP = 'M6 15l6-6 6 6';

/** The top bar's Plan button: what the days ahead follow, and the way one step back. */
export function PlanButton({ planner }: { planner: AgendaPlanner }) {
  const { inUse, open, toggle } = planner;
  return (
    <button type="button" className="px-pl-btn" data-testid="agenda-plans" aria-expanded={open} aria-label={`Plans: ${inUse.map((p) => p.letter).join(' and ')} in use`} title="See all your plans (P)" onClick={toggle}>
      {inUse.map((p) => (
        <PlanMark key={p.id} letter={p.letter} on />
      ))}
      <span className="px-pl-btn-t">{inUse.length === 1 ? `Plan ${inUse[0]!.letter}` : `Plans ${inUse.map((p) => p.letter).join(' + ')}`}</span>
    </button>
  );
}

/** "2h 30m behind": the missed work, and the way to the plan that catches it. */
export function BehindButton({ planner }: { planner: AgendaPlanner }) {
  if (planner.behind === 0 || planner.look || planner.open) return null;
  return (
    <button type="button" className="px-pl-behind" data-testid="agenda-behind" title="See which plan catches it" onClick={planner.stepBack}>
      {fmtDuration(planner.behind)} behind
    </button>
  );
}

/** A plan's name, or the field it is typed in. */
function PlanName({ plan, planner }: { plan: AgendaPlan; planner: AgendaPlanner }) {
  const field = useRef<HTMLInputElement | null>(null);
  const editing = planner.renaming === plan.id;
  useLayoutEffect(() => {
    if (!editing) return;
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [editing]);
  /** Enter and Escape end it; the blur that follows must not end it twice. */
  const ended = useRef(false);
  useEffect(() => {
    ended.current = false;
  }, [editing]);
  const end = (name: string | null) => {
    if (ended.current) return;
    ended.current = true;
    planner.rename(plan.id, name);
  };
  if (!editing) return <span className="px-pl-name">{plan.name}</span>;
  return (
    <input
      ref={field}
      className="px-pl-ren"
      data-testid="plan-name"
      aria-label="Plan name"
      maxLength={60}
      defaultValue={plan.name}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => end(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        end(e.key === 'Enter' ? e.currentTarget.value : null);
      }}
    />
  );
}

/** The hours the cards draw: the working day, and whatever any plan has outside it. */
function hoursShown(w: PlanWorld, shown: readonly Projection[], days: readonly string[], minuteOf: (at: number) => number): [number, number] {
  let lo = 24 * 60;
  let hi = 0;
  for (const d of days) {
    for (const h of dayHours(d, w.windows, w.tz)) {
      const from = minuteOf(h.start);
      lo = Math.min(lo, from);
      hi = Math.max(hi, from + (h.end - h.start) / MIN);
    }
  }
  for (const p of shown) {
    for (const x of p.placed) {
      const from = minuteOf(x.startsAt);
      lo = Math.min(lo, from);
      hi = Math.max(hi, Math.min(24 * 60, from + (x.endsAt - x.startsAt) / MIN));
    }
  }
  return hi > lo ? [Math.max(0, lo - 15), Math.min(24 * 60, hi + 15)] : [8 * 60, 20 * 60];
}

interface MiniBox {
  id: string;
  date: string;
  start: number;
  end: number;
  cls: string;
  title: string;
  taskId: string | null;
  hex: string | null;
}

/** A plan's week (or its one day) small: what is where, and the tasks that were missed outlined. */
const MiniPlan = memo(function MiniPlan({ boxes, days, today, nowMin, hours: [lo, hi], traced }: { boxes: readonly MiniBox[]; days: readonly string[]; today: string; nowMin: number; hours: readonly [number, number]; traced: string | null }) {
  const n = days.length;
  const one = n === 1;
  const lanes = useMemo(() => laneLayout(boxes.map((b) => ({ id: b.id, start: days.indexOf(b.date) * 1440 + b.start, end: days.indexOf(b.date) * 1440 + b.end }))), [boxes, days]);
  const top = (m: number) => Math.min(100, Math.max(0, ((m - lo) / (hi - lo)) * 100));
  const todayAt = days.indexOf(today);
  return (
    <div className={`px-pl-mini${one ? ' px-pl-mini--day' : ''}`} style={{ '--n': n } as CSSProperties}>
      <div className="px-pl-mini-d">
        {days.map((d) => (
          <span key={d} className={d === today ? 'px-pl-mini-t' : undefined}>
            {weekdayOf(d)}
            {one && ` ${Number(d.slice(8))}`}
          </span>
        ))}
      </div>
      <div className="px-pl-mini-p">
        {boxes.map((b) => {
          const { lane, lanes: of } = lanes.get(b.id) ?? { lane: 0, lanes: 1 };
          const w = 100 / n / of;
          return (
            <div
              key={b.id}
              className={`px-pl-box ${b.cls}${traced !== null && b.taskId === traced ? ' px-pl-box--me' : ''}`}
              data-task={b.taskId ?? undefined}
              style={{
                left: `calc(${(days.indexOf(b.date) * 100) / n + lane * w}% + 2px)`,
                width: `calc(${w}% - ${of > 1 ? 2 : 4}px)`,
                top: `${top(b.start)}%`,
                height: `calc(${top(b.end) - top(b.start)}% - 1px)`,
                ...(b.hex ? { '--px-vc': b.hex } : null),
              } as CSSProperties}
            >
              {one && <span>{b.title}</span>}
            </div>
          );
        })}
        {todayAt >= 0 && <div className="px-pl-mini-now" style={{ left: `${(todayAt * 100) / n}%`, width: `${100 / n}%`, top: `${top(nowMin)}%` }} />}
      </div>
    </div>
  );
});

const datesText = (dates: readonly string[]): string => dates.map(weekdayOf).join(', ');

/** Every plan of the week (or of the day the Day view shows) beside the one in use, and a card to add one. */
export function PlansOverview({ planner, blocks, weekText, hexOf, clockOf }: {
  planner: AgendaPlanner;
  /** The calendar's own blocks. */
  blocks: readonly AgendaBlock[];
  /** "Jan 18–24" for a week that is not this one. */
  weekText: string | null;
  hexOf: (taskId: string) => string | null;
  clockOf: (at: number) => string;
}) {
  const { world: w, plans, inUse, scope, notDone } = planner;
  const days = scope ?? w.days;
  const one = scope !== null;
  const lone = inUse.length === 1 ? inUse[0]! : null;
  const cards = useMemo(() => {
    const ahead = days.filter((d) => d >= w.today);
    const others = plans.filter((p) => p.id !== lone?.id && p.dates.some((d) => ahead.includes(d)));
    return [{ plan: null as AgendaPlan | null, p: projectCalendar(w) }, ...others.map((plan) => ({ plan, p: projectPlan(w, plan, scope) }))];
  }, [w, plans, lone, days, scope]);

  /** An instant as its day and the minute of it. */
  const onDay = useCallback(
    (at: number): { date: string; min: number } => {
      const date = bucketDate(asEpochMillis(at), 0, w.tz);
      return { date, min: (at - localInstant(date, 0, w.tz)) / MIN };
    },
    [w.tz],
  );
  const hours = useMemo(() => hoursShown(w, cards.map((c) => c.p), days, (at) => onDay(at).min), [w, cards, days, onDay]);

  const notDoneIds = useMemo(() => new Set(notDone.map((b) => b.id)), [notDone]);
  const boxesOf = useMemo(() => {
    // what no plan moves: appointments, blocked-off time
    const same = blocks
      .filter((b) => b.status === 'committed' && !b.superseded && !b.allDay && b.blockKind !== 'break' && (b.blockKind !== 'task' || b.anchored))
      .map((b): MiniBox => boxAt(b.id, b.startsAt, b.endsAt, b.title, null, null, isBlockedOff(b) ? 'px-pl-box--off' : 'px-pl-box--fixed'));
    function boxAt(id: string, from: number, to: number, title: string, taskId: string | null, hex: string | null, cls: string): MiniBox {
      const { date, min } = onDay(from);
      return { id, date, start: min, end: min + (to - from) / MIN, title, taskId, hex, cls };
    }
    // a session worked on but not finished: outlined on the calendar, as a missed one is, and where a plan carries on with it
    const look = (x: PlacedTask, using: boolean): string => {
      if (x.state === 'done') return 'px-pl-box--done';
      if (x.state === 'worked') return using && notDoneIds.has(x.key) ? 'px-pl-box--worked' : 'px-pl-box--done';
      if (x.state === 'missed') return 'px-pl-box--missed';
      return x.after !== null || notDoneIds.has(x.key) ? 'px-pl-box--caught' : '';
    };
    return cards.map(({ plan, p }) => [...same, ...p.placed.map((x) => boxAt(x.key, x.startsAt, x.endsAt, x.title, x.taskId, hexOf(x.taskId), look(x, plan === null)))].filter((b) => days.includes(b.date)));
  }, [cards, blocks, days, hexOf, notDoneIds, onDay]);

  // point at a task to find it in every plan at once
  const [traced, setTraced] = useState<string | null>(null);
  const tip = useRef<HTMLDivElement | null>(null);
  const onMove = (e: ReactMouseEvent) => {
    const id = e.target instanceof Element ? (e.target.closest<HTMLElement>('[data-task]')?.dataset.task ?? null) : null;
    if (id !== traced) setTraced(id);
    placeTip(e.clientX, e.clientY);
  };
  const at = useRef<[number, number]>([0, 0]);
  const placeTip = (x: number, y: number) => {
    at.current = [x, y];
    const el = tip.current;
    if (!el) return;
    el.style.left = `${Math.min(Math.max(8, x + 14), window.innerWidth - el.offsetWidth - 8)}px`;
    el.style.top = `${Math.min(Math.max(8, y + 16), window.innerHeight - el.offsetHeight - 8)}px`;
  };
  useLayoutEffect(() => {
    if (traced) placeTip(...at.current);
  }, [traced]);

  const fade = useScrollFade<HTMLDivElement>(48);
  const n = cards.length + (planner.canAdd ? 1 : 0);
  const starts: [PlanStart, ReactNode, string, string][] = [
    ['copy', <Line key="i" d={COPY} />, one ? `Copy ${weekdayLongOf(days[0]!)}` : 'Copy this week', 'Then drag what differs'],
    ['left', <Ic key="i" name="list" />, 'What’s left', 'Packed in order'],
    ['empty', <Line key="i" d={SHEET} />, 'Empty', tr('Drag tasks in')],
  ];
  const tracedTitle = traced === null ? null : (cards.flatMap((c) => c.p.placed).find((x) => x.taskId === traced)?.title ?? '');

  return (
    <div className={`px-pl-ov${traced !== null ? ' px-pl-ov--tracing' : ''}`} data-testid="plans-overview" onMouseMove={onMove} onMouseLeave={() => setTraced(null)}>
      <div className="px-pl-ov-h">
        <b>{one ? `Plans for ${weekdayLongOf(days[0]!)}` : weekText === null ? 'Plans for this week' : `Plans for ${weekText}`}</b>
        {notDone.length > 0 && (
          <span data-testid="plans-missed">
            <i />
            {tr(`${notDone.length} ${notDone.length === 1 ? 'task' : 'tasks'} not done, and where each plan puts ${notDone.length === 1 ? 'it' : 'them'}`)}
          </span>
        )}
        <button type="button" className="px-btn px-pl-quiet" data-testid="plans-close" onClick={() => planner.stepIn()}>
          <Ic name="x" /> Close
        </button>
      </div>
      <div className="px-pl-ov-g px-rows--scroll" ref={fade} style={{ '--c': one ? n : n <= 4 ? 2 : 3 } as CSSProperties}>
        {cards.map(({ plan, p }, i) => (
          <PlanCard key={plan?.id ?? 'use'} planner={planner} plan={plan} projection={p}>
            <MiniPlan boxes={boxesOf[i]!} days={days} today={w.today} nowMin={onDay(w.now).min} hours={hours} traced={traced} />
          </PlanCard>
        ))}
        {planner.canAdd && (
          <div className="px-pl-card px-pl-card--new" data-plan-new>
            <div className="px-pl-card-h"><Ic name="plus" /> New plan</div>
            <div className="px-pl-starts">
              {starts.map(([kind, icon, label, sub]) => (
                <button key={kind} type="button" className="px-pl-start" data-testid={`plan-new-${kind}`} onClick={() => planner.make(kind)}>
                  {icon}
                  <span>
                    <b>{label}</b>
                    <small>{sub}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {traced !== null && (
        <div ref={tip} className="px-pl-tip" data-testid="plan-tip" role="status">
          <b>{tracedTitle}</b>
          <div>
            {cards.map(({ plan, p }) => {
              const mine = p.placed.filter((x) => x.taskId === traced);
              const letter = plan?.letter ?? inUse[0]?.letter ?? 'A';
              return [
                <PlanMark key={`m${plan?.id ?? ''}`} letter={letter} on={plan === null} size={16} />,
                <span key={`t${plan?.id ?? ''}`}>{mine.length === 0 ? 'To schedule' : mine.map((x) => `${weekdayOf(onDay(x.startsAt).date)} ${clockOf(x.startsAt)}${x.state === 'missed' ? ', not done' : x.state === 'worked' ? ', worked on' : ''}`).join(' · ')}</span>,
              ];
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** One plan's card. `plan` null: the calendar as it is, under the plan (or plans) it follows. */
function PlanCard({ planner, plan, projection, children }: { planner: AgendaPlanner; plan: AgendaPlan | null; projection: Projection; children: ReactNode }) {
  const { world: w, inUse, behind } = planner;
  const using = plan === null;
  const lead = plan ?? (inUse.length === 1 ? inUse[0]! : null);
  const [menu, setMenu] = useState(false);
  const dots = useRef<HTMLButtonElement | null>(null);
  const letter = lead?.letter ?? 'use';
  const says = using ? (behind > 0 ? `${fmtDuration(behind)} behind` : 'On track') : planSummary(w, projection);
  const open = () => planner.stepIn(using ? null : plan.id);
  return (
    <div className={`px-pl-card${using ? ' px-pl-card--use' : ''}`} data-testid={`plan-card-${letter}`} data-plan-card={lead?.id ?? 'mixed'} data-use={using ? 'true' : undefined} onClick={open}>
      <div className="px-pl-card-h">
        {lead ? <PlanMark letter={lead.letter} on={using} /> : inUse.map((p) => <PlanMark key={p.id} letter={p.letter} on />)}
        {lead && planner.renaming === lead.id ? (
          <PlanName plan={lead} planner={planner} />
        ) : (
          <button type="button" className="px-pl-open" aria-label={using ? 'Back to the calendar' : `Open ${plan.name}`} onClick={(e) => { e.stopPropagation(); open(); }}>
            {lead ? lead.name : 'Your week'}
          </button>
        )}
        {using ? <small>In use</small> : plan.dates.length < 7 && <small>{datesText(plan.dates.filter((d) => w.days.includes(d)))} only</small>}
        {lead && (
          <button ref={dots} type="button" className="px-ag-ib px-pl-dots" data-testid={`plan-menu-${letter}`} aria-label={`${lead.name}: options`} aria-haspopup="dialog" aria-expanded={menu} onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }}>
            <Ic name="dots" />
          </button>
        )}
      </div>
      <div className="px-pl-card-b">{children}</div>
      <div className="px-pl-card-f">
        <span data-testid={`plan-says-${letter}`} title={says}>{says}</span>
        {!using && (
          <button type="button" className="px-btn" data-testid={`plan-use-${letter}`} aria-label={`Use ${plan.name}`} onClick={(e) => { e.stopPropagation(); planner.use(plan.id); }}>
            Use
          </button>
        )}
      </div>
      {menu && lead && (
        // (React passes a portal's clicks on to the card: they are the menu's own)
        <div onClick={(e) => e.stopPropagation()}>
          <PlanMenu planner={planner} plan={lead} anchor={dots} onClose={() => setMenu(false)} />
        </div>
      )}
    </div>
  );
}

function PlanMenu({ planner, plan, anchor, onClose }: { planner: AgendaPlanner; plan: AgendaPlan; anchor: RefObject<HTMLElement | null>; onClose: () => void }) {
  const item = (name: string, icon: ReactNode, label: string, act: () => void, danger = false) => (
    <button type="button" className={`px-menu-item${danger ? ' px-menu-item--danger' : ''}`} data-testid={`plan-${name}`} onClick={() => { onClose(); act(); }}>
      {icon}
      {label}
    </button>
  );
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={184} label={`${plan.name}: options`} className="px-pl-pop px-pl-menu" testId="plan-menu">
      {item('rename', <Ic name="pen" />, 'Rename', () => planner.startRename(plan.id))}
      {planner.canAdd && item('duplicate', <Line d={COPY} />, 'Duplicate', () => planner.duplicate(plan.id))}
      {planner.plans.indexOf(plan) > 0 && item('earlier', <Line d={UP} />, 'Move earlier', () => planner.moveEarlier(plan.id))}
      {plan.activeOn.length === 0 && item('delete', <Ic name="trash" />, 'Delete plan', () => planner.remove(plan.id), true)}
    </AnchorPop>
  );
}

/** Over the foot of the calendar while a plan is open full size: its name, what it does, and Use. */
export function PlanBar({ planner, onShowMoved, onShowOut }: { planner: AgendaPlanner; onShowMoved: (on: boolean) => void; onShowOut: () => void }) {
  const look = planner.look;
  if (!look) return null;
  const { plan, projection: p } = look;
  return (
    <div
      className="px-pl-bar"
      data-testid="plan-bar"
      role="toolbar"
      aria-label={plan.name}
      // A press on a button while the name is being typed leaves the field be until the
      // click has landed: ended on the press, the bar would shrink to the name and slide
      // the button out from under the pointer, and the click would be lost.
      onMouseDown={(e) => {
        if (e.target instanceof Element && e.target.closest('button')) e.preventDefault();
      }}
      onClickCapture={(e) => {
        const typing = document.activeElement;
        if (typing instanceof HTMLInputElement && typing !== e.target && e.currentTarget.contains(typing)) typing.blur();
      }}
    >
      <span className="px-pl-bar-n">
        <PlanMark letter={plan.letter} on={false} size={22} />
        <PlanName plan={plan} planner={planner} />
      </span>
      <button type="button" className="px-pl-count" data-testid="plan-moved" onMouseEnter={() => onShowMoved(true)} onMouseLeave={() => onShowMoved(false)} onFocus={() => onShowMoved(true)} onBlur={() => onShowMoved(false)}>
        <b>{p.moved.length}</b> move
      </button>
      {p.out.length > 0 && (
        <button type="button" className="px-pl-count px-pl-count--warn" data-testid="plan-out" onClick={onShowOut}>
          <b>{p.out.length}</b> unscheduled
        </button>
      )}
      <button type="button" className="px-btn px-pl-quiet" data-testid="plan-all" onClick={planner.stepBack}>All plans</button>
      <button type="button" className="px-btn px-btn--primary" data-testid="plan-use" onClick={() => planner.use(plan.id)}>Use Plan {plan.letter}</button>
    </div>
  );
}

/** The rail while a plan is open: what would change, in the plan's order. */
export function PlanChanges({ planner, hexOf, clockOf, dateOf, onPoint }: { planner: AgendaPlanner; hexOf: (taskId: string) => string | null; clockOf: (at: number) => string; dateOf: (at: number) => string; onPoint: (key: string | null) => void }) {
  const list = useScrollFade<HTMLDivElement>(26);
  const look = planner.look;
  if (!look) return null;
  const { plan, projection: p } = look;
  const when = (at: number) => `${weekdayOf(dateOf(at))} ${clockOf(at)}`;
  const row = (key: string, taskId: string, title: string, from: string, to: string | null) => (
    <div key={key} className="px-pl-ch" data-testid={`plan-change-${key}`} style={{ '--px-vc': hexOf(taskId) ?? undefined } as CSSProperties} onMouseEnter={() => onPoint(key)} onMouseLeave={() => onPoint(null)}>
      <i />
      <span>
        <b>{title}</b>
        <small>
          {from}
          {to && <> → <em>{to}</em></>}
        </small>
      </span>
    </div>
  );
  const part = (head: string, rows: ReactNode[]) =>
    rows.length > 0 && (
      <div className="px-pl-chs">
        <div className="px-ag-rail-h">{head}</div>
        {rows}
      </div>
    );
  return (
    <div className="px-ag-rail-card px-rows--scroll" data-testid="plan-changes">
      <div className="px-rows-scroll px-ag-rail" ref={list}>
        <div className="px-ag-rail-day">
          <div className="px-ag-rail-name">
            <div className="px-ag-rail-wd">Preview</div>
            <div className="px-ag-rail-dn">Plan {plan.letter}</div>
          </div>
          <PlanMark letter={plan.letter} on={false} size={36} />
        </div>
        <div className="px-ag-rail-load">{plan.name === `Plan ${plan.letter}` ? 'New plan' : plan.name}{planner.world.days.includes(planner.world.today) && ` · from ${when(planner.world.now)}`}</div>
        {p.moved.length > 0 ? (
          part(`Moves, in Plan ${plan.letter}'s order`, p.moved.map((x) => row(x.key, x.taskId, x.title, x.block ? when(x.block.startsAt) : x.after ? `Worked ${when(x.after.startsAt)}` : 'To schedule', x.after ? `${when(x.startsAt)}, ${fmtDuration((x.endsAt - x.startsAt) / MIN)}` : when(x.startsAt))))
        ) : (
          <div className="px-pl-chs">
            <div className="px-ag-rail-h">Nothing moves</div>
            <p className="px-pl-none">Drag blocks to arrange this plan.</p>
          </div>
        )}
        {part(`No place in Plan ${plan.letter}`, p.out.map((b) => row(b.id, b.taskId!, b.title, when(b.startsAt), 'To schedule')))}
        {part('Unchanged', p.same.map((x) => row(x.key, x.taskId, x.title, when(x.startsAt), null)))}
      </div>
    </div>
  );
}

/** A block pressed while a plan is open: what it is, and the way out of the plan. */
export function PlanBlockCard({ planner, blockKey, anchor, projectOf, whenOf, onClose }: { planner: AgendaPlanner; blockKey: string; anchor: HTMLElement; projectOf: (taskId: string) => string | null; whenOf: (at: number) => string; onClose: () => void }) {
  const ref = useRef<HTMLElement | null>(anchor);
  ref.current = anchor;
  const x = planner.look?.projection.placed.find((p) => p.key === blockKey);
  if (!planner.look || !x) return null;
  const project = projectOf(x.taskId);
  return (
    <AnchorPop anchor={ref} onClose={onClose} width={250} label={x.title} className="px-pl-pop px-pl-block" testId="plan-block-card" noFocus>
      <b>{x.title}</b>
      <p>{fmtDuration((x.endsAt - x.startsAt) / MIN)}{project && ` · ${project}`}</p>
      {x.after && <p data-testid="plan-block-after">What’s left after {whenOf(x.after.startsAt)}</p>}
      {x.slot !== null && x.state === 'next' && (
        <button type="button" className="px-btn" data-testid="plan-take-out" onClick={() => { onClose(); planner.takeOut(blockKey); }}>
          Remove from Plan {planner.look.plan.letter}
        </button>
      )}
    </AnchorPop>
  );
}
