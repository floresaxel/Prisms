/**
 * Plan › Projects › Landscape: every project on one field, by completion
 * (left → the finish line on the right) against a switchable vertical axis —
 * effort left, time invested, or leverage. Each project is its pentagon (the
 * band thickens with completion, in its vision's colour; bigger for a bigger
 * project), the links between projects are thin arcs, and pointing at a project
 * traces its links and reads it out underneath. Clicking one opens its details.
 *
 * Drawn as one inline SVG on a white card: no halos, glows or filters — a thin
 * accent ring marks the open project, the rest dims while one is traced.
 */
import { useMemo, useState } from 'react';

import {
  buildLandscapeLayout,
  LANDSCAPE_AXES,
  STANDING_LABEL,
  type LandscapeYAxis,
  type ProjectLinkSummary,
  type ProjectOverview,
} from '../projects-model';
import { pentagonRing } from './pentagon';
import { ProjectEmblem } from './ProjectEmblem';
import { pentagonPath } from './ProjectDot';

const W = 920;
const H = 430;
const PAD = { left: 64, right: 36, top: 30, bottom: 46 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;
/**
 * 0 % and 100 % sit this far inside the plot, so a project on an edge — not
 * started, finished, no effort left — keeps its pentagon and its name inside the
 * field instead of on top of the axis labels.
 */
const INSET = { x: 52, top: 28, bottom: 34 };
/** The model sizes pentagons for a larger field; this one draws them smaller. */
const NODE_SCALE = 0.6;
const LABEL_MAX = 22;

const OUTER_RING = pentagonRing(1);

const px = (xPct: number) => PAD.left + INSET.x + (xPct / 100) * (PLOT_W - 2 * INSET.x);
const py = (yPct: number) => PAD.top + INSET.top + ((100 - yPct) / 100) * (PLOT_H - INSET.top - INSET.bottom);

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

type Box = { x0: number; y0: number; x1: number; y1: number };
type LabelSpot = { x: number; y: number; anchor: 'start' | 'middle' | 'end' };
type FieldNode = { id: string; x: number; y: number; r: number; label: string };

/** Rough text widths, enough to keep names apart: 11px names, 10px spaced capitals. */
const NAME_CHAR = 6.2;
const QUAD_CHAR = 7.2;
const FIELD: Box = { x0: PAD.left + 2, y0: PAD.top + 2, x1: W - 4, y1: PAD.top + PLOT_H - 2 };

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const inField = (b: Box) => b.x0 >= FIELD.x0 && b.x1 <= FIELD.x1 && b.y0 >= FIELD.y0 && b.y1 <= FIELD.y1;

/**
 * Where each name goes: under its pentagon, else beside it on the right, else
 * above, else on the left — the first spot that stays in the field and clear of
 * every other pentagon and every name already placed.
 */
function placeNames(nodes: readonly FieldNode[]): { spots: Map<string, LabelSpot>; taken: Box[] } {
  const marks = nodes.map((n) => ({ id: n.id, box: { x0: n.x - n.r - 5, y0: n.y - n.r - 5, x1: n.x + n.r + 5, y1: n.y + n.r + 5 } }));
  const names: Box[] = [];
  const spots = new Map<string, LabelSpot>();
  for (const n of nodes) {
    const w = n.label.length * NAME_CHAR;
    const options: [LabelSpot, Box][] = [
      [{ x: 0, y: n.r + 13, anchor: 'middle' }, { x0: n.x - w / 2, y0: n.y + n.r + 3, x1: n.x + w / 2, y1: n.y + n.r + 16 }],
      [{ x: n.r + 7, y: 4, anchor: 'start' }, { x0: n.x + n.r + 6, y0: n.y - 6, x1: n.x + n.r + 7 + w, y1: n.y + 7 }],
      [{ x: 0, y: -(n.r + 7), anchor: 'middle' }, { x0: n.x - w / 2, y0: n.y - n.r - 17, x1: n.x + w / 2, y1: n.y - n.r - 4 }],
      [{ x: -(n.r + 7), y: 4, anchor: 'end' }, { x0: n.x - n.r - 7 - w, y0: n.y - 6, x1: n.x - n.r - 6, y1: n.y + 7 }],
    ];
    const clashes = (b: Box) =>
      marks.filter((m) => m.id !== n.id && overlaps(m.box, b)).length + names.filter((o) => overlaps(o, b)).length;
    const pick =
      options.find(([, b]) => inField(b) && clashes(b) === 0) ??
      options.filter(([, b]) => inField(b)).sort((a, b) => clashes(a[1]) - clashes(b[1]))[0] ??
      options[0]!;
    spots.set(n.id, pick[0]);
    names.push(pick[1]);
  }
  return { spots, taken: [...marks.map((m) => m.box), ...names] };
}

export function ProjectLandscape({
  projects,
  links,
  selectedId,
  onSelect,
}: {
  projects: readonly ProjectOverview[];
  links: readonly ProjectLinkSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [yAxis, setYAxis] = useState<LandscapeYAxis>('effort');
  const [showLinks, setShowLinks] = useState(true);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const layout = useMemo(() => buildLandscapeLayout(projects, yAxis), [projects, yAxis]);
  const pointById = useMemo(() => new Map(layout.points.map((pt) => [pt.project.id, pt])), [layout.points]);
  const visibleLinks = useMemo(() => links.filter((l) => pointById.has(l.from) && pointById.has(l.to)), [links, pointById]);
  const placed = useMemo(
    () =>
      placeNames(
        layout.points.map((pt) => ({
          id: pt.project.id,
          x: px(pt.x),
          y: py(pt.y),
          r: pt.radius * NODE_SCALE,
          label: truncate(pt.project.node.title || 'Untitled', LABEL_MAX),
        })),
      ),
    [layout.points],
  );
  // The four corners are named only where no project (or its name) sits.
  const corners = useMemo(() => {
    const q = layout.axis.quadrants;
    const at = (text: string, x: number, y: number, anchor: 'start' | 'end') => {
      const w = text.length * QUAD_CHAR;
      const box = { x0: anchor === 'start' ? x : x - w, y0: y - 10, x1: anchor === 'start' ? x + w : x, y1: y + 2 };
      return { text, x, y, anchor, show: !placed.taken.some((b) => overlaps(b, box)) };
    };
    return [
      at(q.tl, PAD.left + 10, PAD.top + 16, 'start'),
      // the right-hand two end short of the finish line, not across it
      at(q.tr, px(100) - 8, PAD.top + 16, 'end'),
      at(q.bl, PAD.left + 10, PAD.top + PLOT_H - 9, 'start'),
      at(q.br, px(100) - 8, PAD.top + PLOT_H - 9, 'end'),
    ];
  }, [layout.axis.quadrants, placed]);

  // Only a pointer (or keyboard focus) traces: the open project's card covers the field anyway.
  const focusId = hoverId;
  const connected = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    for (const l of visibleLinks) {
      if (l.from === focusId) set.add(l.to);
      if (l.to === focusId) set.add(l.from);
    }
    return set;
  }, [focusId, visibleLinks]);
  const active = focusId ? (pointById.get(focusId) ?? null) : null;

  if (projects.length === 0) {
    return (
      <p className="px-pj-none" data-testid="pj-landscape-empty">
        No projects match these filters.
      </p>
    );
  }

  return (
    <div className="px-pj-view px-pj-land" data-testid="pj-landscape">
      <div className="px-pj-view-bar">
        <span className="px-pj-view-lbl">Up the side</span>
        <div className="px-vd-units" role="radiogroup" aria-label="Landscape vertical axis">
          {LANDSCAPE_AXES.map((a) => (
            <button
              key={a.value}
              type="button"
              role="radio"
              aria-checked={yAxis === a.value}
              className={`px-vd-unit${yAxis === a.value ? ' px-vd-unit--on' : ''}`}
              data-testid={`pj-land-axis-${a.value}`}
              onClick={() => setYAxis(a.value)}
            >
              {a.label}
            </button>
          ))}
        </div>
        <span className="px-grow" />
        {visibleLinks.length > 0 && (
          <button
            type="button"
            className={`px-pj-chip${showLinks ? ' px-pj-chip--on' : ''}`}
            aria-pressed={showLinks}
            data-testid="pj-land-links"
            onClick={() => setShowLinks((s) => !s)}
          >
            Links between projects · {visibleLinks.length}
          </button>
        )}
      </div>

      <svg
        className={`px-pj-land-svg${connected ? ' px-pj-land-svg--tracing' : ''}`}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Project landscape: completion against ${layout.axis.label.toLowerCase()}`}
      >
        <defs>
          <marker id="pj-arc-head" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0.5 L5.5,3 L0,5.5 Z" fill="var(--px-border-2)" />
          </marker>
          <marker id="pj-arc-head-hot" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0.5 L5.5,3 L0,5.5 Z" fill="var(--px-accent)" />
          </marker>
        </defs>

        {/* grid: completion every 25 %, the vertical axis in quarters */}
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={`x${v}`}>
            <line
              x1={px(v)}
              y1={PAD.top}
              x2={px(v)}
              y2={PAD.top + PLOT_H}
              className={v === 100 ? 'px-pj-land-finish' : v === 50 ? 'px-pj-land-mid' : 'px-pj-land-grid'}
            />
            <text x={px(v)} y={PAD.top + PLOT_H + 18} textAnchor="middle" className="px-pj-land-tick">
              {v}%
            </text>
          </g>
        ))}
        {layout.yTicks.map((t) => (
          <g key={`y${t.pct}`}>
            <line
              x1={PAD.left}
              y1={py(t.pct)}
              x2={PAD.left + PLOT_W}
              y2={py(t.pct)}
              className={t.pct === 50 ? 'px-pj-land-mid' : 'px-pj-land-grid'}
            />
            <text x={PAD.left - 10} y={py(t.pct) + 3.5} textAnchor="end" className="px-pj-land-tick">
              {t.label}
            </text>
          </g>
        ))}
        <text x={px(100)} y={PAD.top - 10} textAnchor="middle" className="px-pj-land-finish-lbl">
          Finish line
        </text>

        <text x={PAD.left + PLOT_W / 2} y={H - 8} textAnchor="middle" className="px-pj-land-axis">
          Completion →
        </text>
        <text
          x={14}
          y={PAD.top + PLOT_H / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${PAD.top + PLOT_H / 2})`}
          className="px-pj-land-axis"
        >
          {layout.axis.yTitle} →
        </text>

        {/* the four corners, named */}
        {corners.map(
          (c) =>
            c.show && (
              <text key={c.text} x={c.x} y={c.y} textAnchor={c.anchor} className="px-pj-land-quad">
                {c.text}
              </text>
            ),
        )}

        {/* links between projects: thin arcs, the traced project's in accent */}
        {showLinks &&
          visibleLinks.map((l) => {
            const a = pointById.get(l.from)!;
            const b = pointById.get(l.to)!;
            const x1 = px(a.x);
            const y1 = py(a.y);
            const x2 = px(b.x);
            const y2 = py(b.y);
            const dx = x2 - x1;
            const dy = y2 - y1;
            const dist = Math.hypot(dx, dy) || 1;
            // start and end at the pentagons' edges, so the arrowhead touches the one it points at
            const sx = x1 + (dx / dist) * (a.radius * NODE_SCALE + 3);
            const sy = y1 + (dy / dist) * (a.radius * NODE_SCALE + 3);
            const ex = x2 - (dx / dist) * (b.radius * NODE_SCALE + 5);
            const ey = y2 - (dy / dist) * (b.radius * NODE_SCALE + 5);
            const lift = Math.min(40, dist * 0.18);
            const mx = (sx + ex) / 2 - (dy / dist) * lift;
            const my = (sy + ey) / 2 + (dx / dist) * lift;
            const hot = focusId === l.from || focusId === l.to;
            return (
              <path
                key={`${l.from}>${l.to}`}
                d={`M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`}
                className={`px-pj-land-arc${l.blocking ? ' px-pj-land-arc--blk' : ''}${hot ? ' px-pj-land-arc--hot' : ''}`}
                markerEnd={hot ? 'url(#pj-arc-head-hot)' : 'url(#pj-arc-head)'}
              />
            );
          })}

        {layout.points.map((pt) => {
          const p = pt.project;
          const r = pt.radius * NODE_SCALE;
          const done = p.standing === 'done';
          const waiting = p.standing === 'blocked' && p.pct <= 0;
          const selected = p.id === selectedId;
          const dim = connected !== null && !connected.has(p.id);
          return (
            <g
              key={p.id}
              className={
                'px-pj-land-node' +
                (selected ? ' px-pj-land-node--sel' : '') +
                (p.id === hoverId ? ' px-pj-land-node--hot' : '') +
                (dim ? ' px-pj-land-node--dim' : '')
              }
              transform={`translate(${px(pt.x).toFixed(1)} ${py(pt.y).toFixed(1)})`}
              role="button"
              tabIndex={0}
              data-testid={`pj-land-node-${p.id}`}
              aria-label={`${p.node.title}: ${p.pct}% done, ${layout.axis.label.toLowerCase()} ${pt.yFormatted}`}
              onClick={() => onSelect(p.id)}
              onMouseEnter={() => setHoverId(p.id)}
              onMouseLeave={() => setHoverId((cur) => (cur === p.id ? null : cur))}
              onFocus={() => setHoverId(p.id)}
              onBlur={() => setHoverId((cur) => (cur === p.id ? null : cur))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(p.id);
                }
              }}
            >
              {selected && (
                <path
                  d={OUTER_RING}
                  transform={`scale(${(r + 4.5).toFixed(2)})`}
                  className="px-pj-land-ring"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {/* white under the band, so an arc passing behind does not show through */}
              <path d={OUTER_RING} transform={`scale(${r.toFixed(2)})`} fill="var(--px-surface)" />
              {waiting ? (
                <path
                  d={OUTER_RING}
                  transform={`scale(${r.toFixed(2)})`}
                  fill="none"
                  stroke="var(--px-faint)"
                  strokeWidth={1.3}
                  strokeDasharray="3 2.4"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : (
                <path d={pentagonPath(done ? 100 : p.pct)} transform={`scale(${r.toFixed(2)})`} fill={p.visionHex} fillRule="evenodd" />
              )}
              {done && (
                <path
                  d={`M ${(-r * 0.36).toFixed(1)} ${(r * 0.08).toFixed(1)} L ${(-r * 0.1).toFixed(1)} ${(r * 0.33).toFixed(1)} L ${(r * 0.38).toFixed(1)} ${(-r * 0.17).toFixed(1)}`}
                  fill="none"
                  stroke="#fff"
                  strokeWidth={Math.max(1.6, r * 0.18)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {p.isRunning && !done && <circle cx={r * 0.95} cy={-r * 0.8} r={3} className="px-pj-land-run" />}
              <text
                x={placed.spots.get(p.id)?.x ?? 0}
                y={placed.spots.get(p.id)?.y ?? r + 13}
                textAnchor={placed.spots.get(p.id)?.anchor ?? 'middle'}
                className="px-pj-land-lbl"
              >
                {truncate(p.node.title || 'Untitled', LABEL_MAX)}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="px-pj-view-foot" data-testid="pj-landscape-strip">
        {active ? (
          <>
            <ProjectEmblem color={active.project.visionHex} pct={active.project.pct} standing={active.project.standing} size={14} />
            <b>{active.project.node.title}</b>
            <span>
              {[
                active.project.roadmap?.title,
                STANDING_LABEL[active.project.standing],
                `${active.project.pct}% done`,
                `${layout.axis.label}: ${active.yFormatted}`,
                active.project.unblocks.length > 0 ? `unlocks ${active.project.unblocks.length}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </>
        ) : (
          <span>Bigger pentagons are bigger projects; the band fills as work is done. Point at one to trace its links.</span>
        )}
      </div>
    </div>
  );
}
