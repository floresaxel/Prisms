/**
 * The views card on Plan › Roadmap: one roadmap's projects three ways.
 *
 *   Flow      (default, when the screen passes `flow`) the builder: outcomes,
 *             projects and the order between them, edited in place — see
 *             components/RoadmapFlow.
 *   Order     what has to happen before what: projects in phases, by the
 *             dependencies between them; unlinked ones can happen any time.
 *   Mind map  the roadmap in the middle, projects balanced on both sides, each
 *             with its milestones and tasks as twigs. Folding is the only moving.
 *
 * Order and Mind map are read-only (Outline and List moved to Plan › Projects),
 * laid out for you inside the card: the numbers and links come from roadmap-model, and the detail strip
 * links to Projects. The chosen view is remembered per device. The card runs to
 * the bottom of the window.
 */
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { Ic } from '@prisms/ui';

import {
  chainOf,
  FLOW_VIEW,
  itemDone,
  layoutMindMap,
  MAP,
  readRoadmapView,
  ROADMAP_VIEWS,
  twigsOf,
  writeRoadmapView,
  type MindMapLayout,
  type RoadmapModel,
  type RoadmapProject,
  type RoadmapView,
} from '../roadmap-model';
import { dateText } from '../date-text';
import { shortMinutes, type ShapeNode } from '../vision-shape';

import { useTabSwap } from './tabSwap';
import { tr } from '../terms';

const plural = (n: number, word: string) => tr(`${n} ${word}${n === 1 ? '' : 's'}`);
const fmtDue = (iso: string | null) =>
  iso ? dateText(new Date(`${iso}T00:00:00Z`), 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;

/** Track an element's width, from a callback ref (it may mount late). */
function useWidth(): [(el: HTMLElement | null) => (() => void) | undefined, number] {
  const [w, setW] = useState(0);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let pending = 0;
    const ro = new ResizeObserver(([e]) => {
      pending = Math.round(e?.contentRect.width ?? 0);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setW((prev) => (prev === pending ? prev : pending));
      });
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  return [ref, w];
}

/** A small progress ring with the % in it. */
export function Ring({ pct, size = 30 }: { pct: number; size?: number }) {
  const r = size / 2 - 3;
  const c = 2 * Math.PI * r;
  return (
    <svg className="px-rm-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle className="px-rm-ring-bg" cx={size / 2} cy={size / 2} r={r} />
      {pct > 0 && (
        <circle className="px-rm-ring-fg" cx={size / 2} cy={size / 2} r={r} strokeDasharray={`${(c * pct) / 100} ${c}`} />
      )}
      <text x="50%" y="50%">
        {pct}
      </text>
    </svg>
  );
}

export function RoadmapViews({
  model,
  color,
  toolbar,
  flow,
  embedded,
  onNavigate,
}: {
  model: RoadmapModel;
  /** The owning vision's hex: every tint is mixed from it. */
  color: string;
  /** Controls at the bar's right edge (adding a project). */
  toolbar?: ReactNode;
  /** The Flow builder (components/RoadmapFlow). When given it is the first view, and the default. */
  flow?: ReactNode;
  /**
   * Render ONE view's body only — no card, bar or strip — for the roadmap builder,
   * which owns the view switch, the selection and the details panel.
   */
  embedded?: { view: Exclude<RoadmapView, 'flow'>; selectedId: string | null; onPick: (id: string) => void };
  onNavigate: (href: string) => void;
}) {
  const views = flow ? [FLOW_VIEW, ...ROADMAP_VIEWS] : ROADMAP_VIEWS;
  const [stored, setViewState] = useState<RoadmapView>(() => readRoadmapView(!!flow));
  const view: RoadmapView = embedded ? embedded.view : stored === 'flow' && !flow ? 'order' : stored;
  // The card body blurs out and back in on a view switch (tabSwap.ts).
  const [bodyRef, swapBody] = useTabSwap();
  const setView = (v: RoadmapView) => {
    if (v === view) return;
    swapBody(() => setViewState(v));
    writeRoadmapView(v);
  };
  const [ownSelectedId, setSelectedId] = useState<string | null>(null);
  const selectedId = embedded ? embedded.selectedId : ownSelectedId;
  const selected = selectedId ? (model.byId.get(selectedId) ?? null) : null;
  const pick = embedded ? embedded.onPick : (id: string) => setSelectedId((s) => (s === id ? null : id));

  // Fill the window: the card runs from where it starts to the bottom.
  const [fill, setFill] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    let raf = 0;
    const measure = () => {
      raf = 0;
      const el = cardRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + (el.closest('.px-content')?.scrollTop ?? 0);
      setFill(Math.max(420, window.innerHeight - top - 24));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
    };
  }, []);
  // what the body can use: the card less its bar (~56) and strip (~46) and padding
  const bodyFill = Math.max(240, fill - 56 - 46 - 32);

  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(new Set());
  const toggle = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const style = { '--px-rm-c': color, minHeight: embedded ? undefined : fill || undefined } as CSSProperties;
  const empty = model.projects.length === 0;

  const foldButtons = view === 'map' && !empty && (
    <>
      <button
        type="button"
        className="px-btn px-btn--sm px-btn--ghost"
        data-testid="rm-fold-all"
        onClick={() => setFolded(new Set(model.projects.map((p) => p.node.id)))}
      >
        Fold all
      </button>
      <button
        type="button"
        className="px-btn px-btn--sm px-btn--ghost"
        data-testid="rm-unfold-all"
        onClick={() => {
          setFolded(new Set());
          setShowAll(new Set(model.projects.map((p) => p.node.id)));
        }}
      >
        Unfold all
      </button>
    </>
  );
  const body =
    view === 'flow' ? (
      flow
    ) : empty ? (
      <p className="px-muted" data-testid="rm-no-projects" style={{ margin: 'auto', fontSize: 13, textAlign: 'center' }}>
        {tr('This roadmap has no projects yet. Add one, and it appears here.')}
      </p>
    ) : view === 'order' ? (
      <OrderView model={model} selectedId={selectedId} onPick={pick} minHeight={embedded ? 320 : bodyFill} />
    ) : (
      <MindMap
        model={model}
        selectedId={selectedId}
        onPick={pick}
        minHeight={embedded ? 360 : bodyFill - 30}
        folded={folded}
        showAll={showAll}
        onFold={(id) => setFolded((s) => toggle(s, id))}
        onShowAll={(id) => setShowAll((s) => toggle(s, id))}
      />
    );

  if (embedded) {
    return (
      <div className="px-rmv px-rmv--embed" data-testid="rm-embedded" data-view={view} ref={cardRef} style={style}>
        {foldButtons && <div className="px-rmv-embed-bar">{foldButtons}</div>}
        <div className="px-rmv-body">{body}</div>
      </div>
    );
  }

  return (
    <div className="px-mgr-card px-rmv" data-testid="rm-views" data-view={view} ref={cardRef} style={style}>
      <div className="px-rmv-bar">
        <div className="px-vd-units" role="radiogroup" aria-label={tr('Roadmap view')}>
          {views.map((v) => (
            <button
              key={v.value}
              type="button"
              role="radio"
              aria-checked={view === v.value}
              className={`px-vd-unit${view === v.value ? ' px-vd-unit--on' : ''}`}
              data-testid={`rm-view-${v.value}`}
              onClick={() => setView(v.value)}
            >
              <Ic name={v.icon} /> {v.label}
            </button>
          ))}
        </div>
        <div className="px-head-actions">
          {foldButtons}
          {toolbar}
        </div>
      </div>

      <div className={`px-rmv-body${view === 'flow' ? ' px-rmv-body--flow' : ''}`} ref={bodyRef}>{body}</div>

      {view !== 'flow' && <Strip model={model} selected={selected} onNavigate={onNavigate} />}
    </div>
  );
}

/** The strip under the views: the picked project, else the roadmap. */
function Strip({
  model,
  selected,
  onNavigate,
}: {
  model: RoadmapModel;
  selected: RoadmapProject | null;
  onNavigate: (href: string) => void;
}) {
  if (!selected) {
    return (
      <div className="px-rmv-strip" data-testid="rm-strip">
        <span className="px-rmv-kind">{tr('Roadmap')}</span>
        <span className="px-rmv-name">{model.roadmap.title}</span>
        <span className="px-rmv-nums">
          {model.projects.length > 0 ? tr('Pick a project to see it here.') : tr('Projects you add appear in every view.')}
        </span>
      </div>
    );
  }
  const s = selected.shape;
  const due = fmtDue(selected.node.due_date);
  const parts = [
    `${s.tasks - s.openTasks} of ${plural(s.tasks, 'task')} done`,
    `${shortMinutes(s.openMinutes)} left`,
    ...(due ? [`due ${due}`] : []),
    ...(selected.blockedBy.length ? [`blocked by ${titles(model, selected.blockedBy)}`] : []),
  ];
  return (
    <div className="px-rmv-strip" data-testid="rm-strip">
      <span className="px-rmv-kind">{tr('Project')}</span>
      <span className="px-rmv-name">{selected.node.title}</span>
      <span className="px-rmv-nums">{parts.join(' · ')}</span>
      <button type="button" className="px-btn px-btn--sm px-rmv-open" data-testid="rm-open-projects" onClick={() => onNavigate('/projects')}>
        <Ic name="layers" /> {tr('Open in Projects')}
      </button>
    </div>
  );
}

const titles = (model: RoadmapModel, ids: readonly string[]) =>
  ids.map((id) => model.byId.get(id)?.node.title ?? '').join(', ');

const blockerNames = (model: RoadmapModel, p: RoadmapProject): string => {
  const parts: string[] = [];
  for (const id of p.blockedBy) {
    const t = model.byId.get(id)?.node.title;
    if (t) parts.push(t);
  }
  for (const m of p.blockedByMilestones) {
    parts.push(`${tr('Milestone: ')}${m.name || 'Untitled'}`);
  }
  return parts.join(', ');
};

/** The line under a project's name, saying where it stands. */
function standing(model: RoadmapModel, p: RoadmapProject): { text: string; tone: 'blocked' | 'ready' | 'done' | 'plain' } {
  if (p.state === 'done') return { text: '✓ finished', tone: 'done' };
  if (p.state === 'blocked') return { text: `blocked by ${blockerNames(model, p)}`, tone: 'blocked' };
  if (p.waitsOn.length > 0 && p.state === 'todo') return { text: 'ready to start', tone: 'ready' };
  if (p.shape.tasks === 0) return { text: tr('no tasks yet'), tone: 'plain' };
  return { text: `${p.shape.openTasks} open · ${shortMinutes(p.shape.openMinutes)} left`, tone: 'plain' };
}

// --- Order --------------------------------------------------------------------

interface Arrow {
  key: string;
  d: string;
  blocking: boolean;
  hot: boolean;
}

function OrderView({
  model,
  selectedId,
  onPick,
  minHeight,
}: {
  model: RoadmapModel;
  selectedId: string | null;
  onPick: (id: string) => void;
  minHeight: number;
}) {
  const [hoverId, setHoverId] = useState<string | null>(null);
  const lit = hoverId ? chainOf(model, hoverId) : null;
  const stepsRef = useRef<HTMLDivElement | null>(null);
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // Arrows go from each prerequisite's right edge to what it unblocks, measured
  // from the laid-out cards (and again whenever the steps re-flow).
  useLayoutEffect(() => {
    const box = stepsRef.current;
    if (!box) return;
    const draw = () => {
      const b = box.getBoundingClientRect();
      // The builder may show this view zoomed (ZoomStage scales it): screen
      // distances over `k` are the view's own, which the arrows are drawn in.
      const k = box.offsetWidth > 0 && b.width > 0 ? b.width / box.offsetWidth : 1;
      const at = (id: string) => box.querySelector<HTMLElement>(`[data-p="${id}"]`)?.getBoundingClientRect();
      const out: Arrow[] = [];
      for (const p of model.projects) {
        for (const q of p.waitsOn) {
          const from = at(q);
          const to = at(p.node.id);
          if (!from || !to) continue;
          const x1 = (from.right - b.left) / k + box.scrollLeft;
          const y1 = (from.top + from.height / 2 - b.top) / k;
          const x2 = (to.left - b.left) / k + box.scrollLeft - 6;
          const y2 = (to.top + to.height / 2 - b.top) / k;
          const mid = (x1 + x2) / 2;
          out.push({
            key: `${q}>${p.node.id}`,
            d: `M${x1} ${y1} C${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`,
            blocking: p.blockedBy.includes(q),
            hot: lit !== null && lit.has(q) && lit.has(p.node.id),
          });
        }
      }
      setArrows(out);
      setSize({ w: box.scrollWidth, h: b.height / k });
    };
    let raf = 0;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
    };
    draw();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(schedule);
    ro.observe(box);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // `lit` is derived from hoverId, which is in the deps
  }, [model, hoverId]);

  const card = (p: RoadmapProject) => {
    const st = standing(model, p);
    return (
      <button
        key={p.node.id}
        type="button"
        className={
          `px-rm-card px-rm-card--${st.tone}` +
          (selectedId === p.node.id ? ' px-rm-card--sel' : '') +
          (lit && !lit.has(p.node.id) ? ' px-rm-card--dim' : '')
        }
        data-p={p.node.id}
        data-testid={`rm-order-${p.node.id}`}
        data-state={p.state}
        data-step={p.step ?? 'any'}
        onClick={() => onPick(p.node.id)}
        {...litWhileOver(p.node.id, setHoverId)}
      >
        <Ring pct={p.pct} />
        <span className="px-rm-card-main">
          <b>{p.node.title}</b>
          <small>{st.text}</small>
        </span>
      </button>
    );
  };

  const stepName = (i: number, n: number) => (i === 0 ? 'First' : i === n - 1 ? 'Last' : 'Then');
  return (
    <div className="px-rm-order">
      {model.steps.length > 0 ? (
        <div className="px-rm-steps" ref={stepsRef} style={{ minHeight: Math.max(200, minHeight - (model.free.length ? 120 : 0)) }}>
          <svg className="px-rm-arrows" width={size.w} height={size.h} aria-hidden="true">
            <defs>
              <marker id="rm-arrow" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 8 4 0 8z" className="px-rm-arrowhead" />
              </marker>
              <marker id="rm-arrow-b" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 8 4 0 8z" className="px-rm-arrowhead px-rm-arrowhead--b" />
              </marker>
            </defs>
            {arrows.map((a) => (
              <path
                key={a.key}
                d={a.d}
                className={(a.blocking ? 'px-rm-arrow px-rm-arrow--b' : 'px-rm-arrow') + (a.hot ? ' px-rm-arrow--hot' : '')}
                markerEnd={`url(#${a.blocking ? 'rm-arrow-b' : 'rm-arrow'})`}
              />
            ))}
          </svg>
          {model.steps.map((ps, i) => (
            <div key={i} className="px-rm-step" data-testid={`rm-step-${i + 1}`}>
              <h4>
                <b>Phase {i + 1}</b> {stepName(i, model.steps.length)}
              </h4>
              <div className="px-rm-stack">{ps.map(card)}</div>
            </div>
          ))}
        </div>
      ) : (
        <p className="px-muted px-rm-nolinks" data-testid="rm-order-none">
          {tr('None of these projects waits on another yet, so they can happen in any order. Link tasks across projects in Projects › Graph and the order shows here.')}
        </p>
      )}
      {model.free.length > 0 && (
        <div className="px-rm-free" data-testid="rm-order-free">
          <h4>{model.steps.length > 0 ? 'Any time · nothing waits on these' : tr('Projects')}</h4>
          <div className="px-rm-free-row">{model.free.map(card)}</div>
        </div>
      )}
    </div>
  );
}

/**
 * Hover handlers that light a project's chain while the pointer is on the
 * element and clear it the moment it leaves. Focus lights it only when it is
 * keyboard focus: a click (or focus handed back after a sheet closes) must not
 * keep a branch lit with the cursor somewhere else.
 */
function litWhileOver(id: string, set: (id: string | null) => void) {
  const keyboard = (el: Element) => {
    try {
      return el.matches(':focus-visible');
    } catch {
      return true; // engines without :focus-visible (jsdom): treat focus as keyboard
    }
  };
  return {
    onMouseEnter: () => set(id),
    onMouseLeave: () => set(null),
    onFocus: (e: { currentTarget: Element }) => {
      if (keyboard(e.currentTarget)) set(id);
    },
    onBlur: () => set(null),
  };
}

// --- Mind map -----------------------------------------------------------------

function MindMap({
  model,
  selectedId,
  onPick,
  minHeight,
  folded,
  showAll,
  onFold,
  onShowAll,
}: {
  model: RoadmapModel;
  selectedId: string | null;
  onPick: (id: string) => void;
  minHeight: number;
  folded: ReadonlySet<string>;
  showAll: ReadonlySet<string>;
  onFold: (id: string) => void;
  onShowAll: (id: string) => void;
}) {
  const [ref, measured] = useWidth();
  const width = measured || 1100; // before measuring (and in jsdom), lay out wide
  const [hoverId, setHoverId] = useState<string | null>(null);
  const twigs = (p: RoadmapProject) => twigsOf(p, { folded: folded.has(p.node.id), showAll: showAll.has(p.node.id) });
  const layout: MindMapLayout = layoutMindMap(model.projects, twigs, width, minHeight);
  const lit = hoverId ? chainOf(model, hoverId) : null;
  const T = MAP;
  const column = layout.mode === 'column';

  // connectors: root → project (trunk) and project → twig
  const links: { key: string; d: string; twig: boolean; hot: boolean }[] = [];
  const placeOf = new Map(layout.projects.map((p) => [p.id, p]));
  const { x: cx, y: cy } = layout.root;
  for (const pl of layout.projects) {
    const hot = hoverId === pl.id;
    if (column) {
      links.push({ key: `t${pl.id}`, d: `M14 54 L14 ${pl.y - 12} Q14 ${pl.y} ${pl.x} ${pl.y}`, twig: false, hot });
    } else {
      const dir = pl.side === 'right' ? 1 : -1;
      const sx = cx + dir * (T.ROOT_W / 2);
      const ex = pl.side === 'right' ? pl.x : pl.x + T.PROJ_W;
      links.push({ key: `t${pl.id}`, d: `M${sx} ${cy} C${sx + dir * 40} ${cy}, ${ex - dir * 40} ${pl.y}, ${ex} ${pl.y}`, twig: false, hot });
    }
  }
  for (const tw of layout.twigs) {
    const pl = placeOf.get(tw.projectId)!;
    const hot = hoverId === tw.projectId;
    if (column) {
      links.push({ key: `w${tw.projectId}${tw.y}`, d: `M46 ${pl.y + 25} L46 ${tw.y - 8} Q46 ${tw.y} ${tw.x} ${tw.y}`, twig: true, hot });
    } else {
      const dir = tw.side === 'right' ? 1 : -1;
      const fx = tw.side === 'right' ? pl.x + T.PROJ_W + 22 : pl.x - 22;
      links.push({
        key: `w${tw.projectId}${tw.y}`,
        d: `M${fx} ${pl.y} C${fx + dir * 22} ${pl.y}, ${tw.x - dir * 22} ${tw.y}, ${tw.x} ${tw.y}`,
        twig: true,
        hot,
      });
    }
  }
  const twigMax = column
    ? undefined
    : Math.max(90, (layout.mode === 'balanced' ? (width - T.ROOT_W) / 2 : width - T.ROOT_W) - T.REACH - T.PROJ_W - T.TWIG_REACH - 12);

  return (
    <div ref={ref} className="px-rm-mapwrap">
      <div
        className={`px-rm-map px-rm-map--${layout.mode}${lit ? ' px-rm-map--focus' : ''}`}
        data-testid="rm-map"
        data-mode={layout.mode}
        style={{ height: layout.height }}
        onMouseLeave={() => setHoverId(null)}
      >
        <svg className="px-rm-links" width={layout.width} height={layout.height} aria-hidden="true">
          {links.map((l) => (
            <path key={l.key} d={l.d} className={`px-rm-link${l.twig ? ' px-rm-link--twig' : ''}${l.hot ? ' px-rm-link--hot' : ''}`} />
          ))}
        </svg>

        <div
          className="px-rm-root"
          data-testid="rm-map-root"
          style={column ? { left: 0, top: 0 } : { left: cx - T.ROOT_W / 2, top: cy, width: T.ROOT_W }}
        >
          <b>{model.roadmap.title}</b>
          <span>
            {plural(model.projects.length, 'project')} · {model.openTasks} open
          </span>
        </div>

        {layout.projects.map((pl) => {
          const p = model.byId.get(pl.id)!;
          const st = standing(model, p);
          const isLit = !lit || lit.has(pl.id);
          const items = p.shape.children.length;
          return (
            <div key={pl.id}>
              <button
                type="button"
                className={
                  `px-rm-card px-rm-node px-rm-card--${st.tone}` +
                  (pl.side === 'left' && !column ? ' px-rm-node--left' : '') +
                  (selectedId === pl.id ? ' px-rm-card--sel' : '') +
                  (isLit ? '' : ' px-rm-card--dim')
                }
                data-testid={`rm-map-${pl.id}`}
                data-side={pl.side}
                style={column ? { left: pl.x, right: 0, top: pl.y } : { left: pl.x, top: pl.y, width: T.PROJ_W }}
                onClick={() => onPick(pl.id)}
                {...litWhileOver(pl.id, setHoverId)}
              >
                <Ring pct={p.pct} />
                <span className="px-rm-card-main">
                  <b>{p.node.title}</b>
                  <small>{st.text}</small>
                </span>
              </button>
              {!column && items > 0 && (
                <button
                  type="button"
                  className={`px-rm-fold${isLit ? '' : ' px-rm-card--dim'}`}
                  data-testid={`rm-fold-${pl.id}`}
                  aria-expanded={!folded.has(pl.id)}
                  aria-label={`${folded.has(pl.id) ? 'Show' : 'Hide'} what is in ${p.node.title}`}
                  title={`${folded.has(pl.id) ? 'Show' : 'Hide'}${tr(' its task groups and tasks')}`}
                  style={{ left: pl.side === 'right' ? pl.x + T.PROJ_W + 4 : pl.x - 22, top: pl.y }}
                  onClick={() => onFold(pl.id)}
                  {...litWhileOver(pl.id, setHoverId)}
                >
                  {folded.has(pl.id) ? items : '–'}
                </button>
              )}
            </div>
          );
        })}

        {layout.twigs.map((tw) => {
          const isLit = !lit || lit.has(tw.projectId);
          const pos: CSSProperties =
            tw.side === 'right' || column ? { left: tw.x, top: tw.y } : { right: layout.width - tw.x, top: tw.y };
          if (tw.item === null) {
            return (
              <button
                key={`${tw.projectId}-more`}
                type="button"
                className={`px-rm-twig px-rm-twig--more${isLit ? '' : ' px-rm-card--dim'}`}
                data-testid={`rm-more-${tw.projectId}`}
                style={{ ...pos, maxWidth: twigMax }}
                onClick={() => onShowAll(tw.projectId)}
                {...litWhileOver(tw.projectId, setHoverId)}
              >
                +{tw.more} more
              </button>
            );
          }
          return (
            <Twig
              key={tw.item.node.id}
              item={tw.item}
              style={{ ...pos, maxWidth: twigMax }}
              dim={!isLit}
              onEnter={() => setHoverId(tw.projectId)}
              onLeave={() => setHoverId(null)}
            />
          );
        })}
      </div>
    </div>
  );
}

function Twig({
  item,
  style,
  dim,
  onEnter,
  onLeave,
}: {
  item: ShapeNode;
  style: CSSProperties;
  dim: boolean;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const n = item.node;
  const ms = n.node_type === 'milestone';
  const done = itemDone(item);
  return (
    <span
      className={`px-rm-twig${ms ? ' px-rm-twig--ms' : ''}${done ? ' px-rm-twig--done' : ''}${dim ? ' px-rm-card--dim' : ''}`}
      data-testid={`rm-twig-${n.id}`}
      style={style}
      title={n.title}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <i className="px-rm-twig-dot" />
      <span className="px-rm-twig-t">{n.title}</span>
      {ms && (
        <em>
          {item.tasks - item.openTasks}/{item.tasks}
        </em>
      )}
    </span>
  );
}
