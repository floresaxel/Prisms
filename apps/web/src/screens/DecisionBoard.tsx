/**
 * Projects › Decisions: what to work on first, and what that does to the dates.
 *
 * Every open project is scored on the board's criteria. Some the user gives (Impact);
 * the rest Prisms reads off the plan itself: the due date, what waits on it, the hours
 * left. The scores make an order, and a number of hours a week turns the order into
 * dates, with a line where the hours reach. The panel at the right says what is worth
 * a look, shows why a project stands where it does, and compares two.
 *
 * All of it is a draft. "Use this order" is the decision: until then nothing outside
 * this tab moves, and from then on the priority lists follow that order (Tasks ›
 * Status, My Day › By priority, Analytics) until another one is used.
 *
 * What is worked out lives in core (aggregates/decision-plan.ts); here is only what is
 * chosen, kept on the board (`decision_boards.plan`) and so on every device.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import {
  addDays,
  bucketDate,
  CRITERION_SOURCES,
  decisionLooks,
  isoToEpochMillis,
  MAX_PLAN_HOURS,
  projectScores,
  storeDecisionPlan,
  withBefore,
  withPinned,
  withUsedOrder,
  workOut,
  type CriterionSource,
  type DecisionPlan,
  type IsoDate,
  type TreeIndex,
} from '@prisms/core';
import { Ic, Skeleton, useCommands, useDecisionBoards, useDecisionsHydrated, useFactContext, useNodeTree, type CommandContext, type DecisionBoardView } from '@prisms/ui';

import { AnchorPop } from '../components/AnchorPop';
import { DecisionPanel } from '../components/DecisionPanel';
import { DecisionStrip } from '../components/DecisionStrip';
import { DecisionTable } from '../components/DecisionTable';
import { GlassToast } from '../components/GlassToast';
import { MonthGrid } from '../components/MonthGrid';
import { placesMoved, SOURCE_NAME, sourceAbout } from '../decision-text';
import { formatShortDate, withProjectDetails, type ProjectsPortfolio } from '../projects-model';
import { plural, tr } from '../terms';
import { useTodayDate } from '../use-today-date';

/** How long a change offers its Undo. */
const UNDO_MS = 7000;

export interface DecisionBoardProps {
  ctx: CommandContext;
  portfolio: ProjectsPortfolio;
  /** With nothing hidden: a project set aside keeps its tasks there. */
  tree: TreeIndex;
  /** The end of the tab row, where this tab's own controls sit. */
  toolSlot: HTMLElement | null;
  onOpenProject: (id: string) => void;
  /** A card is open over the page: its keys are not the board's. */
  blocked: boolean;
}

export function DecisionBoard(props: DecisionBoardProps) {
  const boards = useDecisionBoards();
  const commands = useCommands(props.ctx);
  const hydrated = useDecisionsHydrated();
  const [picked, setPicked] = useState<string | null>(null);

  if (boards.length === 0) {
    if (!hydrated) return <Skeleton testId="decisions-skeleton" />;
    return (
      <div className="px-rm-empty px-pj-empty">
        <p>{tr('No boards yet. A board weighs your projects against what matters, works out when each would end, and gives you an order to work in.')}</p>
        <button type="button" className="px-btn px-btn--primary" data-testid="new-board" onClick={() => void commands.startBoard('Priorities')}>
          <Ic name="plus" /> New board
        </button>
      </div>
    );
  }
  const inUse = [...boards].filter((b) => b.plan.used !== null).sort((a, b) => (a.plan.used!.at < b.plan.used!.at ? 1 : -1))[0];
  const view = boards.find((b) => b.board.id === picked) ?? inUse ?? boards[0]!;
  return <Board key={view.board.id} {...props} view={view} boards={boards} inUseId={inUse?.board.id ?? null} onPickBoard={setPicked} />;
}

/**
 * The plan as it reads this instant: what was just changed shows at once, and quick
 * changes build on each other, while the store catches up.
 */
function useHeldPlan(stored: DecisionPlan, save: (plan: DecisionPlan) => Promise<void>): [DecisionPlan, (change: (p: DecisionPlan) => DecisionPlan) => void] {
  const [held, setHeld] = useState<DecisionPlan | null>(null);
  const plan = held ?? stored;
  const latest = useRef(plan);
  latest.current = plan;
  const text = (p: DecisionPlan) => JSON.stringify(storeDecisionPlan(p));
  const caught = held !== null && text(held) === text(stored);
  useEffect(() => {
    if (caught) setHeld(null);
  }, [caught]);
  return [
    plan,
    (change) => {
      const next = change(latest.current);
      latest.current = next;
      setHeld(next);
      // refused: back to what the store has
      save(next).catch(() => setHeld(null));
    },
  ];
}

type Pop =
  | { kind: 'score'; projectId: string; criterionId: string; el: HTMLElement }
  | { kind: 'criterion'; id: string; el: HTMLElement }
  | { kind: 'aside'; id: string; el: HTMLElement }
  | { kind: 'add' | 'until' | 'boards' | 'log'; el: HTMLElement };

function Board({
  ctx,
  portfolio,
  tree,
  toolSlot,
  onOpenProject,
  blocked,
  view,
  boards,
  inUseId,
  onPickBoard,
}: DecisionBoardProps & { view: DecisionBoardView; boards: readonly DecisionBoardView[]; inUseId: string | null; onPickBoard: (id: string) => void }) {
  const commands = useCommands(ctx);
  const nodes = useNodeTree();
  const today = useTodayDate() as IsoDate;
  const { dayResetHour, timezone } = useFactContext();
  /** The user's own day an instant falls on: an order used at 1 in the morning is still "today"'s. */
  const dayOf = (iso: string): IsoDate => bucketDate(isoToEpochMillis(iso), dayResetHour, timezone);
  const boardId = view.board.id;
  const [plan, change] = useHeldPlan(view.plan, (p) => commands.setBoardPlan(boardId, p));

  // ── what is tried out before it is stored: hours while the line is dragged, a weight while it slides ──
  const [trying, setTrying] = useState<number | null>(null);
  const [weighing, setWeighing] = useState<{ id: string; weight: number } | null>(null);
  const weighed = weighing !== null && view.criteria.find((c) => c.id === weighing.id)?.weight === weighing.weight;
  useEffect(() => {
    if (weighed) setWeighing(null);
  }, [weighed]);

  const input = useMemo(
    () => (weighing === null ? view.input : { ...view.input, criteria: view.input.criteria.map((c) => (c.id === weighing.id ? { ...c, weight: weighing.weight } : c)) }),
    [view.input, weighing],
  );
  const scores = useMemo(() => projectScores(input), [input]);
  const shown = useMemo(() => (trying === null ? plan : { ...plan, hours: trying }), [plan, trying]);
  const out = useMemo(() => workOut(input, shown, scores), [input, shown, scores]);
  const looks = useMemo(() => decisionLooks(input, shown, out, scores), [input, shown, out, scores]);
  const { facts } = input;
  const titleOf = (id: string) => facts.get(id)?.title || nodes.byId.get(id)?.title || '';
  const aside = portfolio.projects.filter((p) => p.standing === 'aside');

  // ── the order in use, and how far this one has moved from it ──
  const moved = useMemo(() => placesMoved(out.ids, plan.used?.ids ?? null), [out.ids, plan.used]);
  const usedAt = plan.used ? dayOf(plan.used.at) : null;
  const since = usedAt === null ? null : usedAt === today ? 'today' : formatShortDate(usedAt);
  const inUse = inUseId === boardId;
  const fresh = plan.used !== null && out.ids.some((id) => !plan.used!.ids.includes(id));
  const canUse = out.ids.length > 0 && (!inUse || moved.size > 0 || fresh);

  // ── picking a project, and one to compare it with ──
  const [sel, setSel] = useState<string | null>(null);
  const [cmp, setCmp] = useState<string | null>(null);
  const picked = sel !== null && facts.has(sel) ? sel : null;
  const other = picked !== null && cmp !== null && cmp !== picked && facts.has(cmp) ? cmp : null;
  const select = (id: string) => {
    if (picked !== null && other !== null && id !== picked) {
      setCmp(id);
      return;
    }
    setSel(picked === id ? null : id);
    setCmp(null);
  };
  const close = () => (other !== null ? setCmp(null) : setSel(null));
  const compare = (a: string, b?: string) => {
    const i = out.ids.indexOf(a);
    const next = b ?? out.ids[i - 1] ?? out.ids[i + 1];
    if (next === undefined) return;
    setSel(a);
    setCmp(next);
  };

  // ── the popover open, hung under what opened it ──
  const [pop, setPop] = useState<Pop | null>(null);
  const anchor = useMemo(() => ({ current: pop?.el ?? null }), [pop?.el]);
  const openPop = (p: Pop) => setPop((was) => (was?.el === p.el ? null : p));
  const closePop = (refocus = false) => {
    if (refocus) pop?.el.focus({ preventScroll: true });
    setPop(null);
  };

  // ── a change says what it did, and offers to take it back ──
  const [toast, setToast] = useState<{ message: string; undo?: () => void } | null>(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), UNDO_MS);
    return () => window.clearTimeout(t);
  }, [toast]);
  const chosen = (message: string, next: (p: DecisionPlan) => DecisionPlan) => {
    const was = plan;
    change(next);
    setToast({ message, undo: () => change(() => was) });
  };

  const setHours = (hours: number) => change((p) => ({ ...p, hours: Math.max(1, Math.min(MAX_PLAN_HOURS, hours)) }));
  const pin = (id: string) => {
    if (plan.pins.includes(id)) change((p) => withPinned(p, id, false));
    else chosen(`${titleOf(id)} stays on top`, (p) => withPinned(p, id, true));
  };
  const score = (projectId: string, criterionId: string, v: number) =>
    void commands.setScore({ existingId: view.scores.get(`${criterionId}:${projectId}`)?.id, criterionId, projectId, score: v });
  const setAside = (id: string, until: IsoDate | null) => {
    const title = titleOf(id);
    if (sel === id) setSel(null);
    setCmp(null);
    void commands.setProjectAside(id, until);
    setToast({ message: until === null ? `${title} is set aside` : `${title} is set aside until ${formatShortDate(until)}`, undo: () => void commands.bringProjectBack(id) });
  };
  const removeCriterion = (id: string) => {
    const c = view.criteria.find((x) => x.id === id)!;
    const crit = view.input.criteria.find((x) => x.id === id)!;
    const given = [...view.scores].filter(([k]) => k.startsWith(`${id}:`)).map(([k, s]) => ({ projectId: k.slice(id.length + 1), score: s.score }));
    void commands.deleteCriterion(id);
    setToast({
      message: `Removed “${crit.source !== null ? SOURCE_NAME[crit.source] : c.label}”`,
      undo: () => {
        void (async () => {
          const back = await commands.createCriterion({ boardId, label: c.label, weight: c.weight, source: crit.source });
          for (const g of given) await commands.setScore({ criterionId: back, projectId: g.projectId, score: g.score });
        })();
      },
    });
  };
  const useOrder = () => {
    chosen('Your priority lists follow this order now', (p) => withUsedOrder(p, out.ids, new Date().toISOString()));
  };

  // a criterion just added opens on its name, ready to be typed over
  const [naming, setNaming] = useState<string | null>(null);
  useEffect(() => {
    const el = naming === null ? null : document.querySelector<HTMLElement>(`[data-crit="${naming}"]`);
    if (!el) return;
    setNaming(null);
    setPop({ kind: 'criterion', id: naming!, el });
  }, [naming, view.criteria]);

  // ── keys, for the project picked ──
  const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);
  keys.current = (e) => {
    if (picked === null) return false;
    if (e.key === 'Escape') {
      close();
      return true;
    }
    const i = out.ids.indexOf(picked);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = out.ids[i + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next === undefined) return true;
      setCmp(null);
      setSel(next);
      document.querySelector(`[data-testid="dp-row-${next}"]`)?.scrollIntoView?.({ block: 'nearest' });
      return true;
    }
    const mine = view.input.criteria.find((c) => c.source === null);
    if (/^\d$/.test(e.key) && mine) {
      score(picked, mine.id, Number(e.key));
      return true;
    }
    const press = { p: 'dp-pin', s: 'dp-set-aside', c: 'dp-compare' }[e.key.toLowerCase()];
    const button = press === undefined ? null : document.querySelector<HTMLElement>(`[data-testid="${press}"]`);
    button?.click();
    return button !== null;
  };
  useEffect(() => {
    if (blocked) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"]')) return;
      if (document.querySelector('.px-apop, .px-modal')) return;
      if (keys.current(e)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [blocked]);

  const tools: ReactNode = (
    <>
      <button type="button" className="px-dp-tool" aria-haspopup="dialog" data-testid="dp-boards" onClick={(e) => openPop({ kind: 'boards', el: e.currentTarget })}>
        {view.board.title || 'Untitled board'}
        <Ic name="chevd" />
      </button>
      <span className="px-dp-since" data-testid="dp-since">
        {!inUse ? 'Not in use' : moved.size > 0 ? `${plural(moved.size, 'project')} moved since ${since === 'today' ? 'you used it today' : since}` : `In use since ${since}`}
      </span>
      {(plan.used !== null || plan.log.length > 0) && (
        <button type="button" className="px-dp-tool" aria-haspopup="dialog" data-testid="dp-log" onClick={(e) => openPop({ kind: 'log', el: e.currentTarget })}>
          Earlier orders
        </button>
      )}
      <button
        type="button"
        className="px-btn px-btn--sm px-btn--primary"
        data-testid="dp-use"
        disabled={!canUse}
        title={tr('Tasks › Status, My Day › By priority and Analytics follow the order in use')}
        onClick={useOrder}
      >
        Use this order
      </button>
    </>
  );

  return (
    <div className="px-dp" data-testid="decision-board">
      {toolSlot && createPortal(tools, toolSlot)}
      <DecisionStrip
        out={out}
        facts={facts}
        portfolio={portfolio}
        today={today}
        by={plan.by}
        onHours={setHours}
        onUntil={(el) => openPop({ kind: 'until', el })}
        onBy={(by) => change((p) => ({ ...p, by }))}
      />
      <div className="px-dp-two">
        <DecisionTable
          view={view}
          plan={plan}
          input={input}
          scores={scores}
          out={out}
          portfolio={portfolio}
          tree={tree}
          aside={aside}
          moved={moved}
          since={since}
          sel={picked}
          cmp={other}
          onSelect={select}
          onScore={(projectId, criterionId, el) => openPop({ kind: 'score', projectId, criterionId, el })}
          onCriterion={(id, el) => openPop({ kind: 'criterion', id, el })}
          onAddCriterion={(el) => openPop({ kind: 'add', el })}
          onReach={(hours, done) => {
            setTrying(done ? null : hours);
            if (done && hours !== out.hours) setHours(hours);
          }}
          onBringBack={(id) => void commands.bringProjectBack(id)}
        />
        <DecisionPanel
          view={view}
          plan={plan}
          input={input}
          scores={scores}
          out={out}
          looks={looks}
          portfolio={portfolio}
          tree={tree}
          sel={picked}
          cmp={other}
          onClose={close}
          onPin={pin}
          onAside={(id, el) => openPop({ kind: 'aside', id, el })}
          onCompare={compare}
          onBefore={(a, b) => chosen(`${titleOf(a)} goes before ${titleOf(b)}`, (p) => withBefore(p, a, b))}
          onDates={(hours) => chosen(`${hours} hours a week, in order of date`, (p) => ({ ...p, hours, by: 'date', pins: [], before: [] }))}
          onHush={(key) => change((p) => ({ ...p, hushed: [...p.hushed, key] }))}
          onFill={(projectId, criterionId) => {
            const el = document.querySelector<HTMLElement>(`[data-testid="dp-score-${criterionId}-${projectId}"]`);
            el?.scrollIntoView?.({ block: 'nearest' });
            if (el) openPop({ kind: 'score', projectId, criterionId, el });
          }}
          onOpenProject={onOpenProject}
          onWhy={(id, why) => {
            const node = nodes.byId.get(id);
            if (node) void commands.setNodeAttributes(id, withProjectDetails(node.attributes, { why }));
          }}
        />
      </div>

      {pop?.kind === 'score' && (
        <AnchorPop key={`${pop.criterionId}:${pop.projectId}`} anchor={anchor} onClose={closePop} width={334} className="px-dp-pop" label="Score" testId="dp-pop-score">
          <h3>
            {view.criteria.find((c) => c.id === pop.criterionId)?.label} of {titleOf(pop.projectId)}
          </h3>
          <div className="px-dp-ten" role="group">
            {Array.from({ length: 11 }, (_, v) => {
              const on = input.given.get(`${pop.criterionId}:${pop.projectId}`) === v;
              return (
                <button
                  key={v}
                  type="button"
                  aria-pressed={on}
                  data-first={on ? '' : undefined}
                  data-testid={`dp-give-${v}`}
                  onClick={() => {
                    score(pop.projectId, pop.criterionId, v);
                    closePop(true);
                  }}
                >
                  {v}
                </button>
              );
            })}
          </div>
        </AnchorPop>
      )}
      {pop?.kind === 'criterion' && (
        <CriterionPop
          key={pop.id}
          anchor={anchor}
          onClose={closePop}
          label={view.criteria.find((c) => c.id === pop.id)?.label ?? ''}
          source={input.criteria.find((c) => c.id === pop.id)?.source ?? null}
          weight={input.criteria.find((c) => c.id === pop.id)?.weight ?? 1}
          alone={view.criteria.length < 2}
          onRename={(label) => void commands.renameCriterion(pop.id, label)}
          onWeigh={(weight) => {
            setWeighing({ id: pop.id, weight });
            void commands.setCriterionWeight(pop.id, weight).catch(() => setWeighing(null));
          }}
          onRemove={() => {
            closePop();
            removeCriterion(pop.id);
          }}
        />
      )}
      {pop?.kind === 'add' && (
        <AnchorPop anchor={anchor} onClose={closePop} width={250} className="px-dp-pop" label="Add a column" testId="dp-pop-add">
          {CRITERION_SOURCES.some((s) => !input.criteria.some((c) => c.source === s)) && <h3>Prisms fills these in</h3>}
          {CRITERION_SOURCES.filter((s) => !input.criteria.some((c) => c.source === s)).map((s) => (
            <button
              key={s}
              type="button"
              className="px-dp-mi"
              title={sourceAbout(s)}
              data-testid={`dp-add-${s}`}
              onClick={() => {
                closePop(true);
                void commands.createCriterion({ boardId, label: SOURCE_NAME[s], weight: 1, source: s });
              }}
            >
              {SOURCE_NAME[s]}
            </button>
          ))}
          <h3>You score these</h3>
          <button
            type="button"
            className="px-dp-mi"
            data-testid="dp-add-own"
            onClick={() => {
              closePop();
              void commands.createCriterion({ boardId, label: 'New criterion', weight: 1 }).then(setNaming);
            }}
          >
            New criterion
          </button>
        </AnchorPop>
      )}
      {pop?.kind === 'aside' && (
        <AsidePop
          key={pop.id}
          anchor={anchor}
          onClose={closePop}
          today={today}
          onPick={(until) => {
            closePop();
            setAside(pop.id, until);
          }}
        />
      )}
      {pop?.kind === 'until' && (
        <AnchorPop anchor={anchor} onClose={closePop} width={270} className="px-dp-pop" label="Until" testId="dp-pop-until">
          <DayPick
            today={today}
            value={out.until}
            onPick={(iso) => {
              closePop(true);
              change((p) => ({ ...p, until: iso }));
            }}
          />
        </AnchorPop>
      )}
      {pop?.kind === 'boards' && (
        <AnchorPop anchor={anchor} onClose={closePop} width={250} className="px-dp-pop" label="Boards" testId="dp-pop-boards">
          <NameField name={view.board.title} label="Name of this board" onSave={(t) => void commands.renameBoard(boardId, t)} onDone={() => closePop(true)} />
          {boards.length > 1 &&
            boards.map((b) => (
              <button
                key={b.board.id}
                type="button"
                className="px-dp-mi"
                aria-current={b.board.id === boardId || undefined}
                data-testid={`dp-board-${b.board.id}`}
                onClick={() => {
                  closePop();
                  onPickBoard(b.board.id);
                }}
              >
                <span>{b.board.title || 'Untitled board'}</span>
                {b.board.id === inUseId && <small>in use</small>}
              </button>
            ))}
          <button
            type="button"
            className="px-dp-mi"
            data-testid="new-board"
            onClick={() => {
              closePop();
              void commands.startBoard(`Priorities ${boards.length + 1}`).then(onPickBoard);
            }}
          >
            <Ic name="plus" />
            New board
          </button>
        </AnchorPop>
      )}
      {pop?.kind === 'log' && (
        <AnchorPop anchor={anchor} onClose={closePop} width={330} className="px-dp-pop" label="Earlier orders" testId="dp-pop-log" noFocus>
          <h3>Orders you used</h3>
          <ol className="px-dp-log">
            {[...(plan.used ? [plan.used] : []), ...plan.log].map((l) => (
              <li key={l.at}>
                <b>{dayOf(l.at) === today ? 'Today' : formatShortDate(dayOf(l.at))}</b> {l.ids.slice(0, 3).map((id) => tree.byId.get(id)?.title ?? 'a deleted one').join(', ')}
              </li>
            ))}
          </ol>
        </AnchorPop>
      )}

      <GlassToast
        message={toast?.message ?? null}
        action={toast?.undo ? { label: 'Undo', testId: 'dp-undo', onClick: () => { toast.undo!(); setToast(null); } } : undefined}
        className="px-rf-toast px-ag-toast"
        role="status"
        data-testid="dp-toast"
      />
    </div>
  );
}

type PopProps = { anchor: { current: HTMLElement | null }; onClose: (refocus: boolean) => void };

/** A name to type over; Enter or leaving it keeps it. */
function NameField({ name, label, onSave, onDone }: { name: string; label: string; onSave: (name: string) => void; onDone: () => void }) {
  const [text, setText] = useState(name);
  const latest = useRef({ text, name, onSave });
  latest.current = { text, name, onSave };
  useEffect(
    () => () => {
      const l = latest.current;
      if (l.text.trim() !== '' && l.text.trim() !== l.name) l.onSave(l.text.trim());
    },
    [],
  );
  return (
    <input
      className="px-dp-field"
      data-first="select"
      aria-label={label}
      data-testid="dp-name-field"
      maxLength={120}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone();
      }}
    />
  );
}

/** What a column means, how much it counts, and a way to take it off. */
function CriterionPop({
  anchor,
  onClose,
  label,
  source,
  weight,
  alone,
  onRename,
  onWeigh,
  onRemove,
}: PopProps & { label: string; source: CriterionSource | null; weight: number; alone: boolean; onRename: (label: string) => void; onWeigh: (weight: number) => void; onRemove: () => void }) {
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={264} className="px-dp-pop" label={label} testId="dp-pop-criterion">
      {source === null ? (
        <>
          <NameField name={label} label="Name of the criterion" onSave={onRename} onDone={() => onClose(true)} />
          <p>You give this one, 0 to 10.</p>
        </>
      ) : (
        <>
          <h3>{SOURCE_NAME[source]}</h3>
          <p>{sourceAbout(source)}</p>
        </>
      )}
      <label className="px-dp-weight">
        <span>Counts</span>
        <input type="range" min={0.5} max={Math.max(6, Math.ceil(weight))} step={0.5} value={weight} data-testid="dp-weight" onChange={(e) => onWeigh(Number(e.target.value))} />
        <b>×{weight}</b>
      </label>
      <button type="button" className="px-dp-mi" disabled={alone} data-testid="dp-remove-criterion" onClick={onRemove}>
        Remove this column
      </button>
    </AnchorPop>
  );
}

/** Set aside until when. */
function AsidePop({ anchor, onClose, today, onPick }: PopProps & { today: IsoDate; onPick: (until: IsoDate | null) => void }) {
  const [other, setOther] = useState(false);
  const soon = addDays(today, 14);
  const quarter = addDays(today, 90);
  // the first of a month a while away, not the one about to start
  let first = addDays(today, 28);
  while (!first.endsWith('-01')) first = addDays(first, 1);
  const item = (text: string, until: IsoDate | null, testId: string) => (
    <button type="button" className="px-dp-mi" data-testid={testId} onClick={() => onPick(until)}>
      <span>{text}</span>
      {until !== null && <small>{formatShortDate(until)}</small>}
    </button>
  );
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={270} className="px-dp-pop" label="Set aside until" testId="dp-pop-aside">
      <h3>Set aside until</h3>
      {other ? (
        <DayPick today={today} value={null} onPick={onPick} />
      ) : (
        <>
          {item('In two weeks', soon, 'dp-aside-soon')}
          {item('The first of the month', first, 'dp-aside-month')}
          {item('In three months', quarter, 'dp-aside-quarter')}
          <button type="button" className="px-dp-mi" data-testid="dp-aside-other" onClick={() => setOther(true)}>
            Another day
          </button>
          {item('Until I bring it back', null, 'dp-aside-open')}
        </>
      )}
      <p>{tr('Its tasks leave your lists. It stays on its roadmap, and what waits on it goes on waiting.')}</p>
    </AnchorPop>
  );
}

/** A day still to come. */
function DayPick({ today, value, onPick }: { today: IsoDate; value: IsoDate | null; onPick: (iso: IsoDate) => void }) {
  const [ym, setYm] = useState((value ?? today).slice(0, 7));
  const step = (n: number) => {
    const [y, m] = ym.split('-').map(Number) as [number, number];
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setYm(d.toISOString().slice(0, 7));
  };
  return (
    <MonthGrid
      ym={ym}
      value={value}
      start={null}
      due={null}
      todayDate={today}
      prev={ym > today.slice(0, 7)}
      onMonth={step}
      onPick={(iso) => {
        if (iso > today) onPick(iso as IsoDate);
      }}
    />
  );
}
