/**
 * The right of Projects › Decisions. With nothing picked it says what is worth a look,
 * each with its way out. A project picked shows why it stands where it does and what
 * would move it; two side by side show what putting either first does to both.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { criterionScore, withBefore, workOut, type DecisionLook, type DecisionOutcome, type DecisionPlan, type ScoringInput, type TreeIndex } from '@prisms/core';
import { Ic, type DecisionBoardView } from '@prisms/ui';

import { andList, endText, lastWorked, lookText, nth, SOURCE_NAME, sourceWhy } from '../decision-text';
import type { ProjectsPortfolio } from '../projects-model';
import { plural, tr } from '../terms';
import { ProjectDot } from './ProjectDot';
import { useScrollFade } from './useScrollFade';

export interface DecisionPanelProps {
  view: DecisionBoardView;
  plan: DecisionPlan;
  input: ScoringInput;
  scores: ReadonlyMap<string, number | null>;
  out: DecisionOutcome;
  looks: readonly DecisionLook[];
  portfolio: ProjectsPortfolio;
  tree: TreeIndex;
  sel: string | null;
  cmp: string | null;
  onClose: () => void;
  onPin: (id: string) => void;
  onAside: (id: string, el: HTMLElement) => void;
  onCompare: (a: string, b?: string) => void;
  onBefore: (a: string, b: string) => void;
  onDates: (hours: number) => void;
  onHush: (key: string) => void;
  onFill: (projectId: string, criterionId: string) => void;
  onOpenProject: (id: string) => void;
  onWhy: (id: string, why: string) => void;
}

const Bar = ({ v, flip = false }: { v: number; flip?: boolean }) => (
  <i className={flip ? 'px-dp-meter px-dp-meter--l' : 'px-dp-meter'} aria-hidden="true">
    <u style={{ width: `${v * 10}%` }} />
  </i>
);

export function DecisionPanel(props: DecisionPanelProps) {
  const { sel, cmp } = props;
  const scroller = useScrollFade<HTMLDivElement>(34);
  const key = `${sel}|${cmp}`;
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [key, scroller]);
  return (
    <aside className="px-dp-panel" ref={scroller} data-testid="dp-panel" aria-label={tr(sel ? 'The project picked' : 'Worth a look')}>
      <div key={key} className="px-dp-pane">
        {sel && cmp ? <Versus {...props} a={sel} b={cmp} /> : sel ? <One {...props} id={sel} /> : <Looks {...props} />}
      </div>
    </aside>
  );
}

const Shut = ({ onClose }: { onClose: () => void }) => (
  <button type="button" className="px-dp-shut" aria-label="Close" title="Close (Esc)" data-testid="dp-close" onClick={onClose}>
    <Ic name="x" />
  </button>
);

function Looks({ looks, portfolio, input, onPin, onAside, onCompare, onDates, onHush, onFill, onOpenProject }: DecisionPanelProps) {
  const titleOf = (id: string) => portfolio.byId.get(id)?.node.title || tr('Untitled project');
  const dueOf = (id: string) => input.facts.get(id)?.due ?? null;
  const act = (l: DecisionLook): ReactNode => {
    const go = (text: string, run: (el: HTMLElement) => void) => (
      <button type="button" className="px-btn px-btn--sm" data-testid={`dp-do-${l.key}`} onClick={(e) => run(e.currentTarget)}>
        {text}
      </button>
    );
    const leave = (
      <button type="button" className="px-btn px-btn--sm px-btn--ghost" data-testid={`dp-leave-${l.key}`} onClick={() => onHush(l.key)}>
        Leave it
      </button>
    );
    switch (l.kind) {
      case 'dates':
        return go('Try it', () => onDates(l.hours));
      case 'late':
        return go('Keep on top', () => onPin(l.id));
      case 'overdue':
        return <>{go('Change the date', () => onOpenProject(l.id))}{leave}</>;
      case 'blank':
        return go('Score', () => onFill(l.ids[0]!, l.criterionId));
      case 'hours':
        return <>{go(l.ids.length > 1 ? 'Open the first' : 'Open it', () => onOpenProject(l.ids[0]!))}{leave}</>;
      case 'quiet':
        return <>{go('Set aside', (el) => onAside(l.id, el))}{leave}</>;
      case 'near':
        return <>{go('Compare', () => onCompare(l.a, l.b))}{leave}</>;
    }
  };
  if (looks.length === 0)
    return (
      <>
        <h2>Nothing needs a look</h2>
        <p className="px-dp-quiet">{input.facts.size === 0 ? tr('Open projects are weighed here.') : 'Every date holds, every score is in, and nothing has gone quiet.'}</p>
      </>
    );
  return (
    <>
      <h2>Worth a look</h2>
      <ul className="px-dp-looks">
        {looks.map((l) => {
          const t = lookText(l, titleOf, dueOf);
          return (
            <li key={l.key} data-testid={`dp-look-${l.kind}`}>
              <b>{t.title}</b>
              <p>{t.detail}</p>
              <div>{act(l)}</div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function One({ id, view, plan, input, scores, out, portfolio, tree, onClose, onPin, onAside, onCompare, onOpenProject, onWhy }: DecisionPanelProps & { id: string }) {
  const { facts, today, criteria } = input;
  const f = facts.get(id);
  const p = portfolio.byId.get(id);
  if (!f || !p) return null;
  const titleOf = (x: string) => portfolio.byId.get(x)?.node.title ?? '';
  const i = out.ids.indexOf(id);
  const x = out.byId.get(id)!;
  const score = scores.get(id) ?? null;
  const pinned = plan.pins.includes(id);
  const why = pinned
    ? 'because you keep it on top'
    : out.lifted.has(id)
      ? `because ${titleOf(out.lifted.get(id)!)} waits on it`
      : plan.by === 'date'
        ? 'in order of date'
        : score === null
          ? 'with no score yet'
          : `with a score of ${score.toFixed(1)}`;

  // what a change of the user's own score would do: only where the score is what decides
  const above = out.ids[i - 1];
  const mine = criteria.findIndex((c) => c.source === null && criterionScore(c, id, input) !== undefined);
  let move: string | null = null;
  if (above && mine >= 0 && score !== null && plan.by === 'score' && !pinned && !plan.pins.includes(above) && !out.lifted.has(above) && !plan.before.some(([a]) => a === above)) {
    const gap = (scores.get(above) ?? 0) - score;
    const known = criteria.reduce((a, c) => a + (criterionScore(c, id, input) === undefined ? 0 : c.weight), 0);
    const now = criterionScore(criteria[mine]!, id, input)!;
    const need = Math.floor(now + (gap * known) / criteria[mine]!.weight + 1);
    const name = view.criteria[mine]!.label;
    if (gap >= 0) move = need <= 10 ? `${name} ${need} instead of ${now} would take it past ${titleOf(above)}.` : `No ${name} score would take it past ${titleOf(above)}.`;
  }

  return (
    <>
      <div className="px-dp-ph">
        <h2>
          <ProjectDot tree={tree} projectId={id} testId={null} />
          <span>{f.title || tr('Untitled project')}</span>
        </h2>
        <Shut onClose={onClose} />
      </div>
      <p className="px-dp-lead" data-testid="dp-lead">
        {nth(i + 1)}, {why}. {x.endsOn === null ? 'No end date yet: nobody has said how long it takes.' : `Ends ${endText(x, f.due)}.`}
      </p>
      <ul className="px-dp-sum">
        {view.criteria.map((c, k) => {
          const crit = criteria[k]!;
          const v = criterionScore(crit, id, input);
          return (
            <li key={c.id}>
              <span>{crit.source !== null ? SOURCE_NAME[crit.source] : c.label}</span>
              <Bar v={v ?? 0} />
              <b>{v ?? '?'}</b>
              <small>×{crit.weight}</small>
              <p>{crit.source !== null ? sourceWhy(crit.source, f, today, titleOf) : v === undefined ? 'Not scored yet' : 'Your score'}</p>
            </li>
          );
        })}
      </ul>
      {move && <p className="px-dp-move" data-testid="dp-move">{move}</p>}
      <Why key={id} text={p.details.why} onSave={(t) => onWhy(id, t)} />
      <p className="px-dp-facts">
        {plural(f.openTasks, 'task')} open, {Math.round(f.percent)}% done. {lastWorked(f, today)}.{f.waitsOn.length > 0 && ` Waits on ${andList(f.waitsOn.map(titleOf))}.`}
      </p>
      <div className="px-dp-acts">
        <button type="button" className="px-btn px-btn--sm" data-testid="dp-pin" onClick={() => onPin(id)}>
          <Ic name="pin" />
          {pinned ? 'Let it move' : 'Keep on top'}
          <kbd>P</kbd>
        </button>
        <button type="button" className="px-btn px-btn--sm" data-testid="dp-set-aside" aria-haspopup="dialog" onClick={(e) => onAside(id, e.currentTarget)}>
          <Ic name="archive" />
          Set aside
          <kbd>S</kbd>
        </button>
        {out.ids.length > 1 && (
          <button type="button" className="px-btn px-btn--sm" data-testid="dp-compare" onClick={() => onCompare(id)}>
            <Ic name="swap" />
            Compare
            <kbd>C</kbd>
          </button>
        )}
        <button type="button" className="px-btn px-btn--sm" data-testid="dp-open" title={tr('Open this project')} onClick={() => onOpenProject(id)}>
          <Ic name="ext" />
          Details
        </button>
      </div>
    </>
  );
}

/** Why the project matters, in a line: kept on the project. */
function Why({ text, onSave }: { text: string; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef<{ draft: string | null; text: string; onSave: (t: string) => void }>({ draft, text, onSave });
  latest.current = { draft, text, onSave };
  const save = () => {
    const l = latest.current;
    if (l.draft !== null && l.draft.trim() !== l.text) l.onSave(l.draft.trim());
  };
  // another row picked while still writing: kept, not dropped
  useEffect(() => () => save(), []);
  return (
    <textarea
      className="px-dp-why"
      rows={1}
      maxLength={240}
      placeholder="Why it matters"
      aria-label="Why it matters"
      data-testid="dp-why"
      value={draft ?? text}
      onChange={(e) => setDraft(e.target.value.replace(/\n/g, ' '))}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.blur();
        }
      }}
      onBlur={save}
    />
  );
}

function Versus({ a, b, view, plan, input, scores, out, tree, onClose, onBefore }: DecisionPanelProps & { a: string; b: string }) {
  const { facts, criteria } = input;
  if (!facts.has(a) || !facts.has(b)) return null;
  const titleOf = (x: string) => facts.get(x)!.title || tr('Untitled project');
  const first = out.ids.indexOf(a) < out.ids.indexOf(b) ? a : b;
  const second = first === a ? b : a;
  const given = (x: string, y: string) => workOut(input, withBefore(plan, x, y), scores);
  const ways = [
    { lead: a, then: b, o: given(a, b) },
    { lead: b, then: a, o: given(b, a) },
  ];
  const swapped = ways.find((w) => w.lead === second)!.o;
  const canSwap = swapped.ids.indexOf(second) < swapped.ids.indexOf(first);
  const total = (x: string) => scores.get(x) ?? null;
  const win = (x: number | null | undefined, y: number | null | undefined) => ((x ?? -1) > (y ?? -1) ? 'px-dp-win' : undefined);
  const ends = (w: (typeof ways)[number], x: string) => {
    const at = w.o.byId.get(x)!;
    return (
      <span key={x} className={at.late > 0 ? 'px-dp-end--late' : undefined}>
        {titleOf(x)} {at.endsOn === null ? 'has no hours to date it by' : `ends ${endText(at, facts.get(x)!.due)}`}
      </span>
    );
  };
  return (
    <>
      <div className="px-dp-ph px-dp-ph--vs" data-testid="dp-versus">
        {[a, b].map((x) => (
          <h2 key={x}>
            <ProjectDot tree={tree} projectId={x} testId={null} />
            <span>{titleOf(x)}</span>
          </h2>
        ))}
        <Shut onClose={onClose} />
      </div>
      <ul className="px-dp-vs">
        {view.criteria.map((c, k) => {
          const [m, n] = [criterionScore(criteria[k]!, a, input), criterionScore(criteria[k]!, b, input)];
          return (
            <li key={c.id}>
              <b className={win(m, n)}>{m ?? '?'}</b>
              <Bar v={m ?? 0} flip />
              <span>{criteria[k]!.source !== null ? SOURCE_NAME[criteria[k]!.source!] : c.label}</span>
              <Bar v={n ?? 0} />
              <b className={win(n, m)}>{n ?? '?'}</b>
            </li>
          );
        })}
        <li className="px-dp-vs-total">
          <b className={win(total(a), total(b))}>{total(a)?.toFixed(1) ?? '–'}</b>
          <span>Score</span>
          <b className={win(total(b), total(a))}>{total(b)?.toFixed(1) ?? '–'}</b>
        </li>
      </ul>
      <dl className="px-dp-if">
        {ways.map((w) => (
          <div key={w.lead}>
            <dt>If {titleOf(w.lead)} goes first</dt>
            <dd>
              {ends(w, w.lead)}
              {ends(w, w.then)}
            </dd>
          </div>
        ))}
      </dl>
      {canSwap ? (
        <button type="button" className="px-btn px-btn--sm px-btn--primary px-dp-swap" data-testid="dp-put-first" onClick={() => onBefore(second, first)}>
          Put {titleOf(second)} first
        </button>
      ) : (
        <p className="px-dp-quiet">
          {titleOf(second)} waits on {titleOf(first)}, so it cannot go first.
        </p>
      )}
      <p className="px-dp-quiet">Pick another row to compare with that one.</p>
    </>
  );
}
