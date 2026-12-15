/**
 * The sunburst view of the Vision "Shape" card, cut from the Prisms pentagon (the
 * icicle is the default; the card owns the state, the summary, the trail and the
 * detail line, and this only draws the chart).
 *
 * The focus sits in the centre pentagon with its % done; each level below it is
 * one ring, and a slice's share of the OUTLINE is its share of the chosen measure
 * (the icicle's layout, bent round: see layoutSunburst — measured along the
 * outline, so its area is honest too). A band on each slice's outer edge, and one
 * round the centre, is how much of it is done. Labels only fit the wider slices,
 * so the focus's children are also listed beside the chart, in ring order, with
 * their share and % done.
 *
 * Every change moves (./sunburstMotion): a zoom opens the branch out while its
 * ring slides into the centre, a new measure tweens every slice to its new size,
 * the hovered slice lifts out, and the chart sweeps in when it first appears.
 */
import { useId, useMemo, useRef, type KeyboardEvent } from 'react';

import {
  cellStat,
  donePercent,
  donePercentLabel,
  fitLabel,
  isDrawnArc,
  layoutSunburst,
  pentagonBandPath,
  pentagonLabelPath,
  PENTAGON_DROP,
  ringRadii,
  SHAPE_METRICS,
  shapeDefinition,
  shapeValue,
  sunburstSlots,
  trailOf,
  typeLabel,
  type ShapeArc,
  type ShapeMetric,
  type ShapeNode,
} from '../vision-shape';

import { useSunburstMotion, type SunburstGeometry } from './sunburstMotion';
import { tr } from '../terms';

/** viewBox geometry, in SVG user units (the chart scales to its box). */
const SIZE = 440;
const RINGS = { inner: 66, outer: 212, gap: 3, maxBand: 72 };
const GEO: SunburstGeometry = {
  cx: SIZE / 2,
  // drop the pentagon so its ink, not its circumcircle, is centred in the box
  cy: SIZE / 2 + PENTAGON_DROP * RINGS.outer,
  ...RINGS,
  edge: 5,
  coreR: RINGS.inner - RINGS.gap - 4,
  coreEdge: 5,
};
/** Rough width of one label character at the 11px label size. */
const CHAR = 6.1;

const PLURAL_TYPE: Record<string, string> = {
  get roadmap() {
    return tr('Roadmaps');
  },
  get project() {
    return tr('Projects');
  },
  get milestone() {
    return tr('Task groups');
  },
  get task() {
    return tr('Tasks');
  },
};

/** Every node under `root`, root excluded, depth first (the order slices stack in). */
function below(root: ShapeNode): ShapeNode[] {
  const out: ShapeNode[] = [];
  const walk = (n: ShapeNode) => {
    for (const c of n.children) {
      out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

const isUnder = (n: ShapeNode, top: ShapeNode): boolean => {
  for (let x: ShapeNode | null = n; x; x = x.parent) if (x === top) return true;
  return false;
};

export function VisionSunburst({
  focus,
  metric,
  hovered,
  pinned,
  onSlice,
  onHover,
}: {
  focus: ShapeNode;
  metric: ShapeMetric;
  hovered: ShapeNode | null;
  pinned: ShapeNode | null;
  /** Same rules as an icicle block: the focus goes up, a branch zooms, a task pins. */
  onSlice: (item: ShapeNode) => void;
  onHover: (id: string | null) => void;
}) {
  // Label paths are referenced by id, so keep it to characters any fragment accepts.
  const uid = 'sun' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const svgRef = useRef<SVGSVGElement>(null);

  const root = trailOf(focus)[0]!;
  const nodes = useMemo(() => below(root), [root]);
  const done = useMemo(() => new Map(nodes.map((n) => [n.node.id, donePercent(n) / 100])), [nodes]);
  const slots = useMemo(() => sunburstSlots(focus, metric), [focus, metric]);
  const arcs = useMemo(() => {
    const m = new Map<string, ShapeArc>();
    for (const a of layoutSunburst(focus, metric)) if (isDrawnArc(a)) m.set(a.item.node.id, a);
    return m;
  }, [focus, metric]);
  let rings = 0;
  for (const a of arcs.values()) rings = Math.max(rings, a.ring);
  const radii = ringRadii(rings, RINGS);

  useSunburstMotion(svgRef, GEO, slots, Math.max(1, rings), donePercent(focus) / 100, done, root.node.id);

  const def = shapeDefinition(focus);
  const missingLabel = !def.hasRoadmaps ? 'no prisms' : !def.hasProjects ? tr('no projects') : tr('no tasks');
  const measure = SHAPE_METRICS.find((m) => m.value === metric)!.label.toLowerCase();

  // The child of the focus that the hovered slice sits under, so its row lights up too.
  let hotRow: ShapeNode | null = hovered;
  while (hotRow && hotRow.parent !== focus) hotRow = hotRow.parent;

  const key = (item: ShapeNode) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSlice(item);
    }
  };

  const kids = focus.children;
  const kidTypes = [...new Set(kids.map((k) => k.node.node_type))];
  const structural = focus.tasks === 0 && kids.every((k) => k.tasks === 0);
  const childrenTotal = kids.reduce((s, c) => s + shapeValue(c, metric), 0);
  const { cx, cy, coreR, coreEdge } = GEO;

  return (
    <div className="px-sun">
      <div className="px-sun-chart">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role="group"
          aria-label={`Sunburst of ${focus.node.title}`}
          className={hovered ? 'px-sun-svg px-sun-svg--hovering' : 'px-sun-svg'}
        >
          {def.sunburstBlur > 0 && (
            <defs>
              <filter id={`${uid}-core-blur`} x="-45%" y="-45%" width="190%" height="190%">
                <feGaussianBlur stdDeviation={def.sunburstBlur} />
              </filter>
            </defs>
          )}
          <g
            aria-hidden="true"
            className={def.stage < 3 ? 'px-sun-core-group px-sun-core-group--soft' : 'px-sun-core-group'}
            data-testid="shape-sunburst-core"
            data-stage={def.stage}
            data-blur={def.sunburstBlur}
            filter={def.sunburstBlur > 0 ? `url(#${uid}-core-blur)` : undefined}
          >
            {def.stage < 3 && (
              <path className="px-sun-core-halo" d={pentagonBandPath(cx, cy, 0, 1, 0, coreR + 8)} />
            )}
            <path className="px-sun-core" d={pentagonBandPath(cx, cy, 0, 1, 0, coreR)} />
            {def.stage === 3 && (
              <>
                <path className="px-sun-core-track" d={pentagonBandPath(cx, cy, 0, 1, coreR - coreEdge, coreR)} />
                <path className="px-sun-core-done" />
              </>
            )}
          </g>
          {nodes.map((item) => {
            const n = item.node;
            const arc = arcs.get(n.id);
            const isDone = n.node_type === 'task' && n.completed_at !== null;
            const cls =
              `px-sun-node px-sun-node--${n.node_type}` +
              (isDone ? ' px-sun-node--done' : '') +
              (item.or ? ' px-sun-node--or' + (item.or.leading ? ' px-sun-node--or-lead' : ' px-sun-node--or-alt') : '') +
              (hovered === item ? ' px-sun-node--hot px-sun-node--lift' : '') +
              (hovered && hovered !== item && (isUnder(item, hovered) || isUnder(hovered, item)) ? ' px-sun-node--lit' : '') +
              (pinned === item ? ' px-sun-node--pinned' : '');
            // Not drawn for this focus and measure: kept only so it can move out
            // (or in), and invisible to a reader and to the pointer.
            if (!arc) {
              return (
                <g key={n.id} data-node={n.id} className={cls + ' px-sun-node--off'} aria-hidden="true">
                  <path className="px-sun-seg" />
                  <path className="px-sun-edge" />
                </g>
              );
            }
            const band = radii[arc.ring - 1]!;
            const stat = cellStat(item, metric);
            const orSuffix = item.or ? (item.or.leading ? ' (OR plan, leading)' : ' (OR plan, alternate)') : '';
            // A label on the slice's longest straight stretch, when the band and the slice can hold one.
            const title = (isDone ? '✓ ' : '') + n.title;
            const line = band.r1 - band.r0 < 20 ? null : pentagonLabelPath(cx, cy, arc.t0, arc.t1, (band.r0 + band.r1) / 2, 7);
            const label = line ? fitLabel(title, Math.floor((line.length - 2) / CHAR)) : '';
            const pathId = `${uid}-lbl-${n.id}`;
            return (
              <g
                key={n.id}
                data-node={n.id}
                data-or-group={item.or?.groupId}
                data-or-leading={item.or ? String(item.or.leading) : undefined}
                className={cls}
              >
                <path
                  className="px-sun-seg"
                  role="button"
                  tabIndex={0}
                  aria-label={`${typeLabel(n.node_type)} ${n.title}: ${stat}${orSuffix}`}
                  data-testid={`shape-arc-${n.id}`}
                  data-ring={arc.ring}
                  data-or-leading={item.or ? String(item.or.leading) : undefined}
                  onClick={() => onSlice(item)}
                  onKeyDown={key(item)}
                  onMouseEnter={() => onHover(n.id)}
                  onMouseLeave={() => onHover(null)}
                  onFocus={() => onHover(n.id)}
                  onBlur={() => onHover(null)}
                >
                  <title>{`${n.title} · ${stat}${orSuffix}`}</title>
                </path>
                <path className="px-sun-edge" />
                {line && label && (
                  <>
                    <path id={pathId} className="px-sun-lblpath" d={line.d} />
                    <text className="px-sun-lbl" textAnchor="middle" dominantBaseline="central" aria-hidden="true">
                      <textPath href={`#${pathId}`} startOffset="50%">
                        {label}
                      </textPath>
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </svg>

        <button
          type="button"
          className={`px-sun-center${focus.parent ? ' px-sun-center--up' : ''}`}
          style={{ top: `${(cy / SIZE) * 100}%` }}
          data-testid="shape-center"
          aria-label={
            focus.tasks > 0
              ? `${typeLabel(focus.node.node_type)} ${focus.node.title}: ${donePercentLabel(focus)}% done${focus.parent ? `. Back to ${focus.parent.node.title}` : ''}`
              : `${typeLabel(focus.node.node_type)} ${focus.node.title}: ${missingLabel}${focus.parent ? `. Back to ${focus.parent.node.title}` : ''}`
          }
          disabled={!focus.parent}
          onClick={() => onSlice(focus)}
        >
          {/* keyed by the focus, so a zoom swaps the words in */}
          <span key={focus.node.id} className="px-sun-center-in">
            <span className="px-sun-center-k">{typeLabel(focus.node.node_type)}</span>
            <span className="px-sun-center-p">{focus.tasks > 0 ? `${donePercentLabel(focus)}%` : '—'}</span>
            <span className="px-sun-center-d">{focus.tasks > 0 ? 'done' : missingLabel}</span>
            {focus.parent && <span className="px-sun-center-u">↑ {focus.parent.node.title}</span>}
          </span>
        </button>
      </div>

      <div className="px-sun-side">
        {kids.length === 0 ? (
          <p className="px-sun-side-empty" data-testid="shape-sunburst-empty-side">
            {focus.node.node_type === 'vision'
              ? tr('No prisms yet — add a prism to start forming outer layers around this vision.')
              : focus.node.node_type === 'roadmap'
                ? tr('No projects in this prism yet.')
                : tr('No tasks in this project yet.')}
          </p>
        ) : (
          <>
            <div className="px-sun-side-h">
              {kidTypes.map((t) => PLURAL_TYPE[t] ?? t).join(' · ')} · {structural ? 'equal layers' : `share of ${measure}`}
            </div>
            {/* keyed by the focus, so a zoom brings the new rows in */}
            <div className="px-sun-rows" key={focus.node.id}>
              {kids.map((c, i) => {
                const v = shapeValue(c, metric);
                const share = structural ? 100 / kids.length : childrenTotal > 0 ? (v / childrenTotal) * 100 : 0;
                const n = c.node;
                const isTask = n.node_type === 'task';
                const isDone = isTask && n.completed_at !== null;
                return (
                  <button
                    key={n.id}
                    type="button"
                    className={
                      'px-sun-row' +
                      (share <= 0 ? ' px-sun-row--zero' : '') +
                      (hotRow === c ? ' px-sun-row--hot' : '') +
                      (c.or && !c.or.leading ? ' px-sun-row--or-alt' : '')
                    }
                    style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}
                    data-testid={`shape-row-${n.id}`}
                    onClick={() => onSlice(c)}
                    onMouseEnter={() => onHover(n.id)}
                    onMouseLeave={() => onHover(null)}
                    onFocus={() => onHover(n.id)}
                    onBlur={() => onHover(null)}
                  >
                    <span className="px-sun-row-top">
                      <span className="px-sun-row-t">{(isDone ? '✓ ' : '') + n.title}</span>
                      {c.or && (
                        <span className={c.or.leading ? 'px-or-badge px-or-badge--lead' : 'px-or-badge'}>
                          {c.or.leading ? 'OR · Leading' : 'OR'}
                        </span>
                      )}
                      <span className="px-sun-row-v">{cellStat(c, metric).replace(/^\d+% done · /, '')}</span>
                    </span>
                    <span className="px-sun-row-bot">
                      <span className="px-sun-track">
                        <i style={{ width: `${share}%` }} />
                      </span>
                      <span className="px-sun-row-pc">
                        {isTask ? `${Math.round(share)}%` : c.tasks > 0 ? `${donePercentLabel(c)}% done` : '—'}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
