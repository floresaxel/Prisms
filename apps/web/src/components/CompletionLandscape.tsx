/**
 * Analytics › Project completion › Landscape: the card's second view. Every
 * unfinished project is its pentagon (the band fills with completion, in its
 * vision's colour), placed by % done across and by time left — or time logged —
 * up the side. The model (`completion-landscape.ts`) does the placing; this
 * draws it at the card's real width, so the text never scales.
 *
 * Deliberately quiet: hairline grid, no links or arrows, names only where they
 * fit (the rest read out on hover), one tinted "close out next" corner and the
 * list of what is in it underneath. Visions in the legend narrow the field.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { TreeIndex } from '@prisms/core';
import { visionColorOf, visionHex } from '@prisms/ui';

import {
  buildCompletionLandscape,
  CLOSE_OUT_PERCENT,
  LANDSCAPE_MEASURES,
  type LandscapeDot,
  type LandscapeMeasure,
} from '../completion-landscape';
import { hoursLeft, type CompletionOverview } from '../project-completion';
import { pentagonRing } from './pentagon';
import { pentagonPath, ProjectDot } from './ProjectDot';
import { tr } from '../terms';

const H = 300;
const PAD = { left: 46, right: 14, top: 16, bottom: 26 };
/** 0 % and 100 % sit this far inside the field, so edge pentagons stay whole. */
const INSET_X = 14;
const INSET_Y = 12;
const LANE_H = 34;
const LABEL_MAX = 20;
const NAME_CHAR = 6.1;
/** Above this (px from the chart's top) the readout opens below the pentagon, not above. */
const TIP_FLIP_Y = 120;
/** "CLOSE OUT NEXT" in 10px spaced capitals. */
const ZONE_LABEL_W = 96;
const OUTER = pentagonRing(1);

type Box = { x0: number; y0: number; x1: number; y1: number };
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function colourOf(d: LandscapeDot): string {
  return d.progress.vision ? visionHex(visionColorOf(d.progress.vision)) : 'var(--px-faint)';
}

const titleOf = (d: LandscapeDot) => d.progress.project.title || tr('Untitled project');

/** The card's own width, so the chart is drawn 1:1 instead of scaled. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let pending = 0;
    const ro = new ResizeObserver((entries) => {
      pending = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setWidth((prev) => (prev === pending ? prev : pending));
      });
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  return [ref, width] as const;
}

interface Placed {
  dot: LandscapeDot;
  id: string;
  cx: number;
  cy: number;
  r: number;
}

/** Nudge pentagons that land on each other apart (deterministic, a few passes). */
function separate(points: Placed[], bounds: Box): void {
  for (let pass = 0; pass < 10; pass++) {
    let moved = false;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i]!;
        const b = points[j]!;
        const min = a.r + b.r + 3;
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.hypot(dx, dy);
        if (dist >= min) continue;
        const angle = dist > 0.01 ? Math.atan2(dy, dx) : (i * 1.7 + j * 2.3) % (Math.PI * 2);
        const push = (min - dist) / 2;
        a.cx -= Math.cos(angle) * push;
        a.cy -= Math.sin(angle) * push;
        b.cx += Math.cos(angle) * push;
        b.cy += Math.sin(angle) * push;
        moved = true;
      }
    }
    for (const p of points) {
      p.cx = Math.min(bounds.x1 - p.r, Math.max(bounds.x0 + p.r, p.cx));
      p.cy = Math.min(bounds.y1 - p.r, Math.max(bounds.y0 + p.r, p.cy));
    }
    if (!moved) break;
  }
}

type Spot = { x: number; y: number; anchor: 'start' | 'middle' | 'end' };

/**
 * A name beside each pentagon — right, left, above, below — wherever it stays in
 * the field and clear of every pentagon and name already placed; close-out
 * projects choose first. A name with nowhere to go is left off (hover reads it).
 */
function placeNames(points: readonly Placed[], field: Box, reserved: readonly Box[]): Map<string, Spot> {
  const marks = points.map((p) => ({ id: p.id, box: { x0: p.cx - p.r - 2, y0: p.cy - p.r - 2, x1: p.cx + p.r + 2, y1: p.cy + p.r + 2 } }));
  const order = [...points].sort(
    (a, b) => Number(b.dot.closeOut) - Number(a.dot.closeOut) || b.dot.progress.percent - a.dot.progress.percent,
  );
  const names: Box[] = [...reserved];
  const spots = new Map<string, Spot>();
  for (const p of order) {
    const w = truncate(titleOf(p.dot), LABEL_MAX).length * NAME_CHAR;
    const { cx, cy, r } = p;
    const options: [Spot, Box][] = [
      [{ x: cx + r + 5, y: cy + 4, anchor: 'start' }, { x0: cx + r + 4, y0: cy - 7, x1: cx + r + 6 + w, y1: cy + 7 }],
      [{ x: cx - r - 5, y: cy + 4, anchor: 'end' }, { x0: cx - r - 6 - w, y0: cy - 7, x1: cx - r - 4, y1: cy + 7 }],
      [{ x: cx, y: cy - r - 6, anchor: 'middle' }, { x0: cx - w / 2, y0: cy - r - 17, x1: cx + w / 2, y1: cy - r - 3 }],
      [{ x: cx, y: cy + r + 13, anchor: 'middle' }, { x0: cx - w / 2, y0: cy + r + 2, x1: cx + w / 2, y1: cy + r + 16 }],
    ];
    const inField = (b: Box) => b.x0 >= field.x0 && b.x1 <= field.x1 && b.y0 >= field.y0 && b.y1 <= field.y1;
    const clear = (b: Box) => !marks.some((m) => m.id !== p.id && overlaps(m.box, b)) && !names.some((n) => overlaps(n, b));
    const pick = options.find(([, b]) => inField(b) && clear(b));
    if (!pick) continue;
    spots.set(p.id, pick[0]);
    names.push(pick[1]);
  }
  return spots;
}

function tipLines(d: LandscapeDot): [string, string][] {
  const p = d.progress;
  const left =
    p.openMinutes > 0
      ? `${hoursLeft(p.openMinutes)}${p.openUnestimated > 0 ? ` + ${p.openUnestimated} unestimated` : ''}`
      : `${p.openUnestimated}${tr(' task' + (p.openUnestimated === 1 ? '' : 's'))} unestimated`;
  return [
    ['Done', `${p.label}% · ${p.doneTasks}/${p.tasks}${tr(' tasks')}`],
    ['Time left', left],
    ['Logged', d.loggedMinutes > 0 ? hoursLeft(d.loggedMinutes) : 'Nothing yet'],
  ];
}

export function CompletionLandscape({
  overview,
  tree,
  loggedMinutes,
}: {
  overview: CompletionOverview;
  tree: TreeIndex;
  loggedMinutes: ReadonlyMap<string, number>;
}) {
  const [measure, setMeasure] = useState<LandscapeMeasure>('left');
  const [visionFilter, setVisionFilter] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [hostRef, hostWidth] = useWidth();

  const projects = useMemo(() => [...overview.groups.flatMap((g) => g.projects), ...overview.done], [overview]);
  const model = useMemo(() => buildCompletionLandscape(projects, measure, loggedMinutes), [projects, measure, loggedMinutes]);
  const axisLabel = LANDSCAPE_MEASURES.find((m) => m.value === measure)!.axis;

  const W = Math.max(360, hostWidth || 640);
  const laneH = model.hasLane ? LANE_H : 0;
  const plotTop = PAD.top;
  const plotBottom = H - PAD.bottom - laneH;
  const px = (x: number) => PAD.left + INSET_X + x * (W - PAD.left - PAD.right - 2 * INSET_X);
  const py = (y: number) => plotBottom - INSET_Y - y * (plotBottom - plotTop - 2 * INSET_Y);
  const laneY = plotBottom + laneH / 2;

  // A handful of projects: cheap enough to place on every render.
  const field: Placed[] = [];
  const lane: Placed[] = [];
  for (const d of model.dots) {
    const r = 6.5 + Math.min(4.5, Math.sqrt(d.progress.tasks));
    const p = { dot: d, id: d.progress.project.id, cx: px(d.x), cy: d.y === null ? laneY : py(d.y), r };
    (d.y === null ? lane : field).push(p);
  }
  separate(field, { x0: PAD.left + 2, y0: plotTop + 1, x1: W - PAD.right, y1: plotBottom - 1 });
  separate(lane, { x0: PAD.left + 2, y0: plotBottom + 2, x1: W - PAD.right, y1: plotBottom + laneH - 2 });
  const placed = [...field, ...lane];

  const zoneX = px(CLOSE_OUT_PERCENT / 100);
  const zoneTop = model.closeOutY === null ? null : Math.max(plotTop, py(model.closeOutY) - INSET_Y / 2);
  const zoneLabel: Box | null =
    zoneTop === null ? null : { x0: W - PAD.right - 8 - ZONE_LABEL_W, y0: zoneTop + 3, x1: W - PAD.right - 8, y1: zoneTop + 17 };
  // With one vision picked, only its projects are named (the rest are faint).
  const named = visionFilter === null ? placed : placed.filter((p) => (p.dot.progress.vision?.id ?? 'none') === visionFilter);
  const names = placeNames(named, { x0: PAD.left + 2, y0: plotTop - 4, x1: W - PAD.right, y1: plotBottom + laneH }, zoneLabel ? [zoneLabel] : []);
  const nothingLogged = measure === 'logged' && model.dots.every((d) => d.loggedMinutes <= 0);

  const visions = useMemo(() => {
    const seen = new Map<string, { id: string; title: string; colour: string; count: number }>();
    for (const d of model.dots) {
      const v = d.progress.vision;
      const id = v?.id ?? 'none';
      const cur = seen.get(id);
      if (cur) cur.count += 1;
      else seen.set(id, { id, title: v?.title || 'No vision', colour: colourOf(d), count: 1 });
    }
    return [...seen.values()];
  }, [model.dots]);

  const matches = (d: LandscapeDot) => visionFilter === null || (d.progress.vision?.id ?? 'none') === visionFilter;
  const hovered = hoverId ? placed.find((p) => p.id === hoverId) ?? null : null;
  const closeOut = model.closeOut.filter(matches);

  if (model.dots.length === 0) {
    return (
      <div className="px-dash-pad px-muted" data-testid="completion-landscape-empty">
        {tr('Nothing in progress to plot — projects show here once they have open tasks.')}
      </div>
    );
  }

  return (
    <div className="px-cl" data-testid="completion-landscape">
      <div className="px-cl-bar">
        <span className="px-cl-axis">{axisLabel} ↑ · % done →</span>
        <div className="px-vd-units px-cl-units" role="radiogroup" aria-label="Up the side">
          {LANDSCAPE_MEASURES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={measure === m.value}
              className={`px-vd-unit${measure === m.value ? ' px-vd-unit--on' : ''}`}
              data-testid={`completion-measure-${m.value}`}
              onClick={() => setMeasure(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="px-cl-host" ref={hostRef}>
        <svg
          className="px-cl-svg"
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${tr('Projects by completion against ')}${axisLabel.toLowerCase()}`}
        >
          {zoneTop !== null && (
            <g data-testid="completion-closeout-zone">
              <rect
                x={zoneX}
                y={zoneTop}
                width={W - PAD.right - zoneX}
                height={plotBottom + laneH - zoneTop}
                rx={8}
                className="px-cl-zone"
              />
              <text x={W - PAD.right - 8} y={zoneTop + 13} textAnchor="end" className="px-cl-zone-lbl">
                Close out next
              </text>
            </g>
          )}

          {model.ticks.map((t) => (
            <g key={t.minutes}>
              <line x1={PAD.left} x2={W - PAD.right} y1={py(t.y)} y2={py(t.y)} className="px-cl-grid" />
              <text x={PAD.left - 8} y={py(t.y) + 3.5} textAnchor="end" className="px-cl-tick">
                {t.label}
              </text>
            </g>
          ))}
          {[0, 25, 50, 75, 100].map((v) => (
            <text key={v} x={px(v / 100)} y={H - 8} textAnchor="middle" className="px-cl-tick">
              {v}%
            </text>
          ))}
          {nothingLogged && (
            <text x={(PAD.left + W - PAD.right) / 2} y={(plotTop + plotBottom) / 2} textAnchor="middle" className="px-cl-note">
              {tr('No time logged on these projects yet')}
            </text>
          )}
          {model.hasLane && (
            <>
              <line x1={PAD.left} x2={W - PAD.right} y1={plotBottom} y2={plotBottom} className="px-cl-lane-rule" />
              <text x={PAD.left - 8} y={laneY + 3.5} textAnchor="end" className="px-cl-tick px-cl-tick--lane">
                No est.
              </text>
            </>
          )}

          {placed.map((p) => {
            const d = p.dot;
            const on = matches(d);
            const hot = p.id === hoverId;
            const name = names.get(p.id);
            return (
              <g
                key={p.id}
                className={`px-cl-node${on ? '' : ' px-cl-node--dim'}${hot ? ' px-cl-node--hot' : ''}${d.closeOut ? ' px-cl-node--close' : ''}`}
                transform={`translate(${p.cx.toFixed(1)} ${p.cy.toFixed(1)})`}
                tabIndex={on ? 0 : -1}
                role="img"
                aria-label={`${titleOf(d)}: ${d.progress.label}% done${d.y === null ? ', no estimate' : `, ${hoursLeft(d.minutes)} ${measure === 'left' ? 'left' : 'logged'}`}`}
                data-testid={`completion-dot-${p.id}`}
                onMouseEnter={() => setHoverId(p.id)}
                onMouseLeave={() => setHoverId((cur) => (cur === p.id ? null : cur))}
                onFocus={() => setHoverId(p.id)}
                onBlur={() => setHoverId((cur) => (cur === p.id ? null : cur))}
              >
                <circle r={p.r + 6} className="px-cl-hit" />
                <path d={OUTER} transform={`scale(${p.r.toFixed(2)})`} className="px-cl-under" />
                <path d={pentagonPath(d.progress.percent)} transform={`scale(${p.r.toFixed(2)})`} fill={colourOf(d)} fillRule="evenodd" />
                {name && on && (
                  <text x={name.x - p.cx} y={name.y - p.cy} textAnchor={name.anchor} className="px-cl-lbl">
                    {truncate(titleOf(d), LABEL_MAX)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            className={`px-vh-tip px-cl-tip${hovered.cy < TIP_FLIP_Y ? ' px-cl-tip--below' : ''}`}
            role="tooltip"
            data-testid="completion-tip"
            style={{
              left: Math.max(100, Math.min(W - 100, hovered.cx)),
              top: hovered.cy < TIP_FLIP_Y ? hovered.cy + hovered.r : hovered.cy - hovered.r,
            }}
          >
            <div className="px-vh-tip-head">
              <span className="px-vh-tip-dot" style={{ background: colourOf(hovered.dot) }} />
              <b>{titleOf(hovered.dot)}</b>
            </div>
            {hovered.dot.progress.vision && <span className="px-vh-tip-vis">{hovered.dot.progress.vision.title}</span>}
            {tipLines(hovered.dot).map(([k, v]) => (
              <div className="px-vh-tip-row" key={k}>
                <span>{k}</span>
                <strong>{v}</strong>
              </div>
            ))}
          </div>
        )}
      </div>

      {visions.length > 1 && (
        <div className="px-cl-legend" role="group" aria-label={tr('Show one vision')}>
          {visions.map((v) => (
            <button
              key={v.id}
              type="button"
              className="px-cl-vis"
              aria-pressed={visionFilter === v.id}
              data-off={visionFilter !== null && visionFilter !== v.id ? 'true' : undefined}
              data-testid={`completion-vision-${v.id}`}
              onClick={() => setVisionFilter((cur) => (cur === v.id ? null : v.id))}
            >
              <span className="px-cl-vis-dot" style={{ background: v.colour }} />
              {v.title}
              <span className="px-cl-vis-n">{v.count}</span>
            </button>
          ))}
        </div>
      )}

      <div className="px-cl-next" data-testid="completion-closeout">
        <span className="px-cl-next-k">Close out next</span>
        {closeOut.length === 0 ? (
          <span className="px-cl-next-none">
            {tr('Nothing yet — a project lands here at')} {CLOSE_OUT_PERCENT}% done with 2h or less estimated left.
          </span>
        ) : (
          <ul className="px-cl-next-list">
            {closeOut.slice(0, 6).map((d) => (
              <li
                key={d.progress.project.id}
                className="px-cl-next-item"
                data-hot={hoverId === d.progress.project.id || undefined}
                onMouseEnter={() => setHoverId(d.progress.project.id)}
                onMouseLeave={() => setHoverId((cur) => (cur === d.progress.project.id ? null : cur))}
              >
                <ProjectDot tree={tree} projectId={d.progress.project.id} />
                <span className="px-cl-next-name">{titleOf(d)}</span>
                <span className="px-cl-next-meta">
                  {d.progress.openMinutes > 0 ? `${hoursLeft(d.progress.openMinutes)} left` : 'no estimate'}
                </span>
              </li>
            ))}
            {closeOut.length > 6 && <li className="px-cl-next-more">+{closeOut.length - 6} more</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
