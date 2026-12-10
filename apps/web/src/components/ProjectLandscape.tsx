/**
 * Plan › Projects › Landscape: an interactive 2D Pentagon Field plotting every
 * project by Completion (0% → 100% finish line) against a switchable Y-axis
 * (Remaining effort, Time invested, or Leverage & priority).
 *
 * Pentagon size reflects project scope (S / M / L or effort), inward band
 * thickness reflects completion %, colour is the owning Vision, and hovering
 * illuminates a project's upstream/downstream dependency arcs. Clicking any
 * pentagon opens its Project Details Editor.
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
import { pentagonPath } from './ProjectDot';

const W = 920;
const H = 460;
const PAD = { left: 68, right: 44, top: 38, bottom: 52 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

const OUTER_RING = pentagonRing(1);

const px = (xPct: number) => PAD.left + (xPct / 100) * PLOT_W;
const py = (yPct: number) => PAD.top + ((100 - yPct) / 100) * PLOT_H;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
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

  const visibleLinks = useMemo(
    () => links.filter((l) => pointById.has(l.from) && pointById.has(l.to)),
    [links, pointById],
  );

  const focusId = hoverId ?? selectedId;
  const connected = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    for (const l of visibleLinks) {
      if (l.from === focusId) set.add(l.to);
      if (l.to === focusId) set.add(l.from);
    }
    return set;
  }, [focusId, visibleLinks]);

  const activePoint = focusId ? (pointById.get(focusId) ?? null) : null;

  if (projects.length === 0) {
    return (
      <div className="px-pj-empty-filter" data-testid="pj-landscape-empty">
        <p>No projects match these filters.</p>
      </div>
    );
  }

  return (
    <div className="px-pj-land" data-testid="pj-landscape">
      <div className="px-pj-land-bar">
        <div className="px-pj-land-ctrl">
          <span className="px-pj-bar-lbl">Vertical axis</span>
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
        </div>

        <label className="px-pj-land-toggle">
          <input type="checkbox" checked={showLinks} onChange={(e) => setShowLinks(e.target.checked)} />
          <span>Dependency arcs ({visibleLinks.length})</span>
        </label>
      </div>

      <div className="px-pj-land-stage">
        <svg
          className={`px-pj-land-svg${hoverId ? ' px-pj-land-svg--hover' : ''}`}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Project landscape: completion versus ${layout.axis.label}`}
        >
          <defs>
            <marker id="pj-arc-head" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
              <path d="M0,0.5 L6.5,3.5 L0,6.5 Z" fill="var(--px-faint)" />
            </marker>
            <marker id="pj-arc-head-hot" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
              <path d="M0,0.5 L6.5,3.5 L0,6.5 Z" fill="var(--px-accent)" />
            </marker>
            <marker id="pj-arc-head-blk" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
              <path d="M0,0.5 L6.5,3.5 L0,6.5 Z" fill="var(--px-amber)" />
            </marker>
          </defs>

          {/* Subtle architectural quadrant backdrop */}
          <rect x={PAD.left} y={PAD.top} width={PLOT_W} height={PLOT_H} rx={10} className="px-pj-land-bg" />

          {/* Quadrant crosshairs at 50% */}
          <line x1={px(50)} y1={PAD.top} x2={px(50)} y2={PAD.top + PLOT_H} className="px-pj-land-mid" />
          <line x1={PAD.left} y1={py(50)} x2={PAD.left + PLOT_W} y2={py(50)} className="px-pj-land-mid" />

          {/* Vertical completion gridlines */}
          {[0, 25, 50, 75, 100].map((v) => (
            <g key={v}>
              <line
                x1={px(v)}
                y1={PAD.top}
                x2={px(v)}
                y2={PAD.top + PLOT_H}
                className={v === 100 ? 'px-pj-land-finish' : 'px-pj-land-grid'}
              />
              <text x={px(v)} y={PAD.top + PLOT_H + 20} textAnchor="middle" className="px-pj-land-tick">
                {v}%
              </text>
            </g>
          ))}

          {/* Finish line label */}
          <text x={px(100) - 6} y={PAD.top - 10} textAnchor="end" className="px-pj-land-finish-lbl">
            Finish line
          </text>

          {/* Horizontal Y-axis gridlines + ticks */}
          {layout.yTicks.map((t) => (
            <g key={t.pct}>
              <line x1={PAD.left} y1={py(t.pct)} x2={PAD.left + PLOT_W} y2={py(t.pct)} className="px-pj-land-grid" />
              <text x={PAD.left - 12} y={py(t.pct) + 4} textAnchor="end" className="px-pj-land-tick">
                {t.label}
              </text>
            </g>
          ))}

          {/* Axis captions */}
          <text x={PAD.left + PLOT_W / 2} y={H - 10} textAnchor="middle" className="px-pj-land-axis-lbl">
            Project completion →
          </text>
          <text
            x={16}
            y={PAD.top + PLOT_H / 2}
            textAnchor="middle"
            transform={`rotate(-90 16 ${PAD.top + PLOT_H / 2})`}
            className="px-pj-land-axis-lbl"
          >
            {layout.axis.yTitle} →
          </text>

          {/* Architectural quadrant hints */}
          <text x={PAD.left + 14} y={PAD.top + 22} className="px-pj-land-quad">
            {layout.axis.quadrants.tl}
          </text>
          <text x={PAD.left + PLOT_W - 14} y={PAD.top + 22} textAnchor="end" className="px-pj-land-quad">
            {layout.axis.quadrants.tr}
          </text>
          <text x={PAD.left + 14} y={PAD.top + PLOT_H - 12} className="px-pj-land-quad">
            {layout.axis.quadrants.bl}
          </text>
          <text x={PAD.left + PLOT_W - 14} y={PAD.top + PLOT_H - 12} textAnchor="end" className="px-pj-land-quad">
            {layout.axis.quadrants.br}
          </text>

          {/* Project dependency arcs */}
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
              // Trim endpoints to pentagon outer radii so arrowheads kiss the pentagon edge
              const sx = x1 + (dx / dist) * (a.radius + 4);
              const sy = y1 + (dy / dist) * (a.radius + 4);
              const ex = x2 - (dx / dist) * (b.radius + 7);
              const ey = y2 - (dy / dist) * (b.radius + 7);
              const curveLift = Math.min(48, dist * 0.2);
              const mx = (sx + ex) / 2 - (dy / dist) * curveLift;
              const my = (sy + ey) / 2 + (dx / dist) * curveLift;
              const hot = focusId === l.from || focusId === l.to;
              const dim = focusId !== null && !hot;
              const marker = l.blocking ? 'url(#pj-arc-head-blk)' : hot ? 'url(#pj-arc-head-hot)' : 'url(#pj-arc-head)';
              return (
                <path
                  key={`${l.from}>${l.to}`}
                  d={`M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`}
                  className={
                    'px-pj-land-arc' +
                    (l.blocking ? ' px-pj-land-arc--blk' : '') +
                    (hot ? ' px-pj-land-arc--hot' : '') +
                    (dim ? ' px-pj-land-arc--dim' : '')
                  }
                  markerEnd={marker}
                />
              );
            })}

          {/* Project Pentagons */}
          {layout.points.map((pt) => {
            const p = pt.project;
            const cx = px(pt.x);
            const cy = py(pt.y);
            const isSel = p.id === selectedId;
            const isHot = p.id === hoverId;
            const isDim = connected !== null && !connected.has(p.id);
            const filled = p.standing === 'done' ? 100 : p.pct;
            const color = p.standing === 'done' ? 'var(--px-green)' : p.visionHex;
            const bandPath = pentagonPath(filled);

            return (
              <g
                key={p.id}
                className={
                  `px-pj-land-node px-pj-land-node--${p.standing}` +
                  (isSel ? ' px-pj-land-node--sel' : '') +
                  (isHot ? ' px-pj-land-node--hot' : '') +
                  (isDim ? ' px-pj-land-node--dim' : '')
                }
                transform={`translate(${cx.toFixed(1)} ${cy.toFixed(1)})`}
                role="button"
                tabIndex={0}
                data-testid={`pj-land-node-${p.id}`}
                aria-label={`${p.node.title}: ${p.pct}% done, ${layout.axis.label} ${pt.yFormatted}`}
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
                {/* Running timer or selected halo */}
                {(isSel || isHot || p.isRunning) && (
                  <path
                    d={OUTER_RING}
                    transform={`scale(${(pt.radius + 5).toFixed(1)})`}
                    fill="none"
                    stroke={p.isRunning ? 'var(--px-door)' : color}
                    strokeWidth={isSel ? 2.2 : 1.5}
                    strokeOpacity={isSel ? 0.75 : 0.45}
                    strokeLinejoin="round"
                  />
                )}

                {/* Blocked amber dashed halo */}
                {p.standing === 'blocked' && (
                  <path
                    d={OUTER_RING}
                    transform={`scale(${(pt.radius + 3.5).toFixed(1)})`}
                    fill="none"
                    stroke="var(--px-amber)"
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    strokeLinejoin="round"
                  />
                )}

                {/* Opaque paper base + vision tint wash */}
                <path d={OUTER_RING} transform={`scale(${pt.radius})`} fill="var(--px-surface)" />
                <path
                  d={OUTER_RING}
                  transform={`scale(${pt.radius})`}
                  fill={color}
                  fillOpacity={p.standing === 'done' ? 0.2 : 0.12}
                />

                {/* Completion band */}
                <path d={bandPath} transform={`scale(${pt.radius})`} fill={color} fillRule="evenodd" />

                {/* Done tick */}
                {p.standing === 'done' && (
                  <path
                    d={`M ${(-pt.radius * 0.34).toFixed(1)} ${(pt.radius * 0.04).toFixed(1)} L ${(-pt.radius * 0.08).toFixed(1)} ${(pt.radius * 0.3).toFixed(1)} L ${(pt.radius * 0.38).toFixed(1)} ${(-pt.radius * 0.22).toFixed(1)}`}
                    fill="none"
                    stroke="#fff"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {/* Crisp project label beneath the pentagon */}
                <text y={pt.radius + 15} textAnchor="middle" className="px-pj-land-lbl">
                  {truncate(p.node.title || 'Untitled', 19)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Live readout strip */}
      <div className="px-pj-land-foot" data-testid="pj-landscape-strip">
        {activePoint ? (
          <>
            <span className="px-pj-land-dot" style={{ background: activePoint.project.visionHex }} />
            <strong>{activePoint.project.node.title}</strong>
            <span className="px-pj-land-meta">
              {activePoint.project.vision?.title ?? 'No vision'}
              {activePoint.project.roadmap ? ` › ${activePoint.project.roadmap.title}` : ''}
              {' · '}
              {STANDING_LABEL[activePoint.project.standing]}
              {' · '}
              {activePoint.project.pct}% done
              {' · '}
              {layout.axis.label}: {activePoint.yFormatted}
              {activePoint.project.unblocks.length > 0 && ` · unlocks ${activePoint.project.unblocks.length}`}
            </span>
          </>
        ) : (
          <span className="px-pj-land-meta">
            Pentagon size reflects scope · band thickness shows completion · hover to trace links · click any project to edit details.
          </span>
        )}
      </div>
    </div>
  );
}
