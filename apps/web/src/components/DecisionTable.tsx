/**
 * The table of Projects › Decisions: a row per open project, in order, with its
 * score on every criterion, the hours left, when it would be worked on (its due date
 * marked, the days past it in red) and the day it would end. A line runs through it
 * where the hours reach: dragging the line asks how many hours a week it would take.
 */
import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';

import { addDays, criterionScore, daysBetween, hoursToReach, type DecisionOutcome, type DecisionPlan, type IsoDate, type ScoringInput, type TreeIndex } from '@prisms/core';
import { Ic, type DecisionBoardView } from '@prisms/ui';

import { days, hoursText, SOURCE_NAME, sourceWhy } from '../decision-text';
import { formatShortDate, type ProjectOverview, type ProjectsPortfolio } from '../projects-model';
import { plural, tr } from '../terms';
import { ProjectDot } from './ProjectDot';

const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Rows (`[data-flip]`) glide to their new place whenever the order changes. */
function useGlide(list: RefObject<HTMLElement | null>, order: string) {
  const seen = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const next = new Map<string, number>();
    for (const row of el.querySelectorAll<HTMLElement>('[data-flip]')) {
      const key = row.dataset.flip!;
      const was = seen.current.get(key);
      next.set(key, row.offsetTop);
      if (was === undefined || was === row.offsetTop || typeof row.animate !== 'function' || reduced()) continue;
      row.animate([{ transform: `translateY(${was - row.offsetTop}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(.2,.7,.2,1)' });
    }
    seen.current = next;
  }, [list, order]);
}

/** The first of every month ahead, as days from today; fewer when they would crowd, and none that would run into "Ends". */
function monthTicks(today: IsoDate, span: number): { day: number; label: string }[] {
  const all: { day: number; label: string }[] = [];
  for (let d = 1; d <= span * 0.82; d++) {
    const iso = addDays(today, d);
    if (iso.endsWith('-01')) all.push({ day: d, label: `${formatShortDate(iso).split(' ')[1]}${span > 330 ? ` ${iso.slice(2, 4)}` : ''}` });
  }
  const step = Math.max(1, Math.ceil(all.length / 5));
  return all.filter((_, i) => i % step === 0);
}

export interface DecisionTableProps {
  view: DecisionBoardView;
  plan: DecisionPlan;
  input: ScoringInput;
  scores: ReadonlyMap<string, number | null>;
  out: DecisionOutcome;
  portfolio: ProjectsPortfolio;
  /** With nothing hidden, so the pentagon of a project set aside still says how far it got. */
  tree: TreeIndex;
  aside: readonly ProjectOverview[];
  /** Places each project moved since the order in use, and when that was put to use. */
  moved: ReadonlyMap<string, number>;
  since: string | null;
  sel: string | null;
  cmp: string | null;
  onSelect: (id: string) => void;
  onScore: (projectId: string, criterionId: string, el: HTMLElement) => void;
  onCriterion: (criterionId: string, el: HTMLElement) => void;
  onAddCriterion: (el: HTMLElement) => void;
  /** Hours tried out while the line is dragged; `done` when it is let go. */
  onReach: (hours: number, done: boolean) => void;
  onBringBack: (id: string) => void;
}

export function DecisionTable({ view, plan, input, scores, out, portfolio, tree, aside, moved, since, sel, cmp, onSelect, onScore, onCriterion, onAddCriterion, onReach, onBringBack }: DecisionTableProps) {
  const { facts, today } = input;
  const list = useRef<HTMLOListElement>(null);
  useGlide(list, `${out.ids.join()}|${out.fit}`);

  const span = Math.max(60, (out.run.at(-1)?.to ?? 0) + 2);
  const at = (d: number): string => `${Math.max(0, Math.min(100, (d / span) * 100))}%`;
  const titleOf = (id: string) => portfolio.byId.get(id)?.node.title ?? '';

  /** How many projects lie above `y`, as if the line itself took no room. */
  const above = (y: number): number => {
    const el = list.current!;
    const cut = el.querySelector<HTMLElement>('.px-dp-cut')!;
    const top = el.getBoundingClientRect().top;
    const rows = [...el.querySelectorAll<HTMLElement>('.px-dp-row')];
    const n = rows.filter((r) => r.offsetTop - (r.offsetTop > cut.offsetTop ? cut.offsetHeight : 0) + r.offsetHeight / 2 < y - top).length;
    return Math.max(1, Math.min(rows.length, n));
  };
  const reach = (count: number) => hoursToReach(out.ids, count, facts, today, out.until);
  const onCutDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.dataset.live = '';
    let hours = out.hours;
    let count = out.fit;
    const move = (x: PointerEvent) => {
      const n = above(x.clientY);
      if (n === count) return;
      count = n;
      hours = reach(n);
      onReach(hours, false);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      delete el.dataset.live;
      onReach(hours, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const onCutKey = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (by === 0) return;
    e.preventDefault();
    e.stopPropagation();
    onReach(reach(Math.max(1, Math.min(out.ids.length, out.fit + by))), true);
  };

  const cut = (
    <li
      key="cut"
      className="px-dp-cut"
      data-flip="cut"
      data-testid="dp-cut"
      role="slider"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={tr('How many projects the hours reach')}
      aria-valuemin={1}
      aria-valuemax={out.ids.length}
      aria-valuenow={out.fit}
      aria-valuetext={`${plural(out.fit, 'project')} at ${out.hours} hours a week`}
      title="Drag it to see how many hours a week it takes"
      onPointerDown={onCutDown}
      onKeyDown={onCutKey}
    >
      <span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7.5 9.5 4.5-5 4.5 5M7.5 14.5l4.5 5 4.5-5" /></svg>
        {out.fit === out.ids.length ? 'All of it' : plural(out.fit, 'project')} done by {formatShortDate(out.until)} at {out.hours}h a week
      </span>
    </li>
  );

  const row = (id: string, i: number): ReactNode => {
    const f = facts.get(id)!;
    const x = out.byId.get(id)!;
    const p = portfolio.byId.get(id);
    const up = moved.get(id) ?? 0;
    const score = scores.get(id) ?? null;
    const mark = plan.pins.includes(id)
      ? { icon: <Ic name="pin" />, text: 'You keep it on top' }
      : out.lifted.has(id)
        ? { icon: <svg className="px-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V5M6 11l6-6 6 6" /></svg>, text: `Moved up: ${titleOf(out.lifted.get(id)!)} waits on it` }
        : plan.before.some(([a]) => a === id)
          ? { icon: <Ic name="swap" />, text: 'You put it here' }
          : null;
    const dueDay = f.due === null ? null : daysBetween(today, f.due) + 1;
    return (
      <li
        key={id}
        className={`px-dp-row px-dp-g${i >= out.fit ? ' px-dp-row--past' : ''}${sel === id ? ' px-dp-row--sel' : ''}${cmp === id ? ' px-dp-row--cmp' : ''}`}
        data-flip={id}
        data-testid={`dp-row-${id}`}
        onClick={(e) => {
          if (!(e.target as Element).closest('button')) onSelect(id);
        }}
      >
        <span className="px-dp-n">
          {i + 1}
          {up !== 0 && (
            <em data-testid={`dp-moved-${id}`} className={up > 0 ? 'px-dp-up' : undefined} title={`${Math.abs(up)} ${Math.abs(up) === 1 ? 'place' : 'places'} ${up > 0 ? 'up' : 'down'} since ${since}`}>
              {up > 0 ? '▲' : '▼'}
              {Math.abs(up)}
            </em>
          )}
        </span>
        <button type="button" className="px-dp-name" aria-pressed={sel === id} data-testid={`dp-name-${id}`} onClick={() => onSelect(id)}>
          <ProjectDot tree={tree} projectId={id} testId={null} />
          <span>{f.title || tr('Untitled project')}</span>
          {mark && <small title={mark.text}>{mark.icon}</small>}
        </button>
        {view.criteria.map((c, k) => {
          const crit = input.criteria[k]!;
          const v = criterionScore(crit, id, input);
          const style = { '--v': v ?? 0 } as CSSProperties;
          return crit.source !== null ? (
            <span key={c.id} className="px-dp-c" style={style} title={sourceWhy(crit.source, f, today, titleOf)} data-testid={`dp-auto-${c.id}-${id}`}>
              {v === undefined ? '?' : v || '·'}
            </span>
          ) : (
            <button
              key={c.id}
              type="button"
              className={`px-dp-c px-dp-c--mine${v === undefined ? ' px-dp-c--none' : ''}`}
              style={style}
              aria-haspopup="dialog"
              aria-label={`${c.label} of ${f.title}: ${v ?? 'not scored'}`}
              data-testid={`dp-score-${c.id}-${id}`}
              onClick={(e) => onScore(id, c.id, e.currentTarget)}
            >
              {v ?? '?'}
            </button>
          );
        })}
        <b className="px-dp-pr" data-testid={`dp-total-${id}`}>{score === null ? '–' : score.toFixed(1)}</b>
        <span className="px-dp-h" title={f.unestimated > 0 ? `${plural(f.unestimated, 'task')} with no estimate` : undefined}>
          {f.leftMinutes === null ? '–' : `${hoursText(f.leftMinutes)}${f.unestimated > 0 ? '+' : ''}`}
        </span>
        <span className="px-dp-when" aria-hidden="true">
          {x.endsOn !== null && <i style={{ left: at(x.from), right: `calc(100% - ${at(x.to)})`, background: p?.visionHex }} />}
          {x.late > 0 && dueDay !== null && <i className="px-dp-late" style={{ left: at(dueDay), right: `calc(100% - ${at(x.to)})` }} />}
          {dueDay !== null && <u className={x.late > 0 ? 'px-dp-late' : undefined} style={{ left: at(dueDay) }} title={`Due ${formatShortDate(f.due)}`} />}
        </span>
        <span className={`px-dp-end${x.late > 0 ? ' px-dp-end--late' : ''}`} data-testid={`dp-end-${id}`}>
          {x.endsOn === null ? '–' : formatShortDate(x.endsOn)}
          {x.late > 0 && <small>{x.late}d late</small>}
        </span>
      </li>
    );
  };

  const rows = out.ids.map(row);
  rows.splice(out.fit, 0, cut);
  return (
    <section className="px-dp-sheet" style={{ '--dp-n': view.criteria.length } as CSSProperties} data-testid={`board-${view.board.id}`}>
      <div className="px-dp-head px-dp-g">
        <span />
        <span>{tr('Project')}</span>
        {view.criteria.map((c, k) => (
          <button key={c.id} type="button" className="px-dp-crit" title="What it means, and how much it counts" aria-haspopup="dialog" data-crit={c.id} data-testid={`dp-crit-${c.id}`} onClick={(e) => onCriterion(c.id, e.currentTarget)}>
            <span>{input.criteria[k]!.source !== null ? SOURCE_NAME[input.criteria[k]!.source!] : c.label}</span>
            <small>×{input.criteria[k]!.weight}</small>
          </button>
        ))}
        <span className="px-dp-pr">Score</span>
        <span className="px-dp-h">Left</span>
        <span className="px-dp-when px-dp-months" aria-hidden="true">
          {monthTicks(today, span).map((m) => (
            <em key={m.day} style={{ left: at(m.day) }}>{m.label}</em>
          ))}
        </span>
        <span className="px-dp-end">
          Ends
          <button type="button" className="px-dp-add" aria-label="Add a column" title="Add a column" aria-haspopup="dialog" data-testid="dp-add-criterion" onClick={(e) => onAddCriterion(e.currentTarget)}>
            <Ic name="plus" />
          </button>
        </span>
      </div>
      {out.ids.length === 0 ? (
        <p className="px-dp-none">{tr('No open projects to weigh.')}</p>
      ) : (
        <ol className="px-dp-list" ref={list} data-testid={`ranking-${view.board.id}`}>
          {rows}
        </ol>
      )}
      {aside.length > 0 && (
        <div className="px-dp-aside" data-testid="dp-aside">
          <b>Set aside</b>
          {aside.map((p) => (
            <div key={p.id} data-testid={`dp-aside-${p.id}`}>
              <ProjectDot tree={tree} projectId={p.id} testId={null} />
              <span>{p.node.title || tr('Untitled project')}</span>
              <small>{p.asideUntil !== null ? `back ${formatShortDate(p.asideUntil)}, in ${days(Math.max(1, daysBetween(today, p.asideUntil)))}` : 'until you bring it back'}</small>
              <button type="button" className="px-btn px-btn--sm px-btn--ghost" data-testid={`dp-back-${p.id}`} onClick={() => onBringBack(p.id)}>
                Bring back
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
