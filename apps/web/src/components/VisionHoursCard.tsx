/**
 * Analytics › Hours by vision & project:
 *  - Cumulative logged hours rolled up per vision (interactive tiles that also
 *    filter the chart below).
 *  - Vertical bar chart of cumulative logged hours per project, tinted by each
 *    project's vision colour.
 *  - Optional "Estimated hours" overlay drawn directly over each project bar
 *    (dashed translucent frame + benchmark cap line), making under-budget vs
 *    over-budget immediately readable.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { formatDayLogDuration, type Instant, type Node, type TreeIndex } from '@prisms/core';
import { useProjectLoggedMinutes, visionColorOf, visionHex } from '@prisms/ui';

import {
  buildHoursAnalytics,
  chartProjectsFor,
  estimateVarianceText,
  formatAxisMinutes,
  niceHourScale,
  shortBarLabel,
  type ProjectHoursRow,
  type VisionFilter,
} from '../analytics-hours';
import { attachChartPan, type ChartPan } from '../chart-pan';
import { ChartGlassEnds, glassLen } from './ChartGlassEnds';
import { PENTAGON_HEIGHT, PENTAGON_WIDTH, pentagonRing } from './pentagon';
import { plural, tr } from '../terms';

const VISION_MARK_VIEWBOX = `${-PENTAGON_WIDTH / 2} -1 ${PENTAGON_WIDTH} ${PENTAGON_HEIGHT}`;
const VISION_MARK_PATH = pentagonRing(1);

const CHART_H = 248;
/** The chart reaches out to the card's sides (over .px-vh-body's padding) so its glass ends sit at the card's edge. */
const BLEED = 16;
const PAD_L = 48 + BLEED;
const PAD_R = 16 + BLEED;
const PAD_T = 30;
const PAD_B = 50;
const INNER_H = CHART_H - PAD_T - PAD_B;
const MIN_SLOT_W = 84;
const MAX_SLOT_W = 148;

function VisionMark({ colour }: { colour: string }) {
  return (
    <svg className="px-pdot" viewBox={VISION_MARK_VIEWBOX} style={{ fill: colour }} aria-hidden="true">
      <path d={VISION_MARK_PATH} />
    </svg>
  );
}

function visionColour(vision: Node | null): string {
  return vision ? visionHex(visionColorOf(vision)) : 'var(--px-slate)';
}

/** Split a project title into at most two neat lines that fit inside `maxChars` per line. */
function wrapLabel(title: string, maxChars: number): [string, string?] {
  const clean = title.trim() || tr('Untitled project');
  if (clean.length <= maxChars) return [clean];
  const cut = clean.lastIndexOf(' ', maxChars);
  const splitAt = cut >= Math.floor(maxChars * 0.45) ? cut : maxChars;
  const first = clean.slice(0, splitAt).trimEnd();
  const rest = clean.slice(splitAt).trimStart();
  if (!rest) return [first];
  if (rest.length <= maxChars) return [first, rest];
  return [first, `${rest.slice(0, Math.max(2, maxChars - 1)).trimEnd()}…`];
}

export function VisionHoursCard({
  now,
  tree,
  hydrated,
}: {
  now: Instant;
  tree: TreeIndex;
  hydrated: boolean;
}) {
  const loggedByProject = useProjectLoggedMinutes(now);
  const analytics = useMemo(() => buildHoursAnalytics(tree, loggedByProject), [tree, loggedByProject]);

  const [showEstimated, setShowEstimated] = useState(false);
  const [visionFilter, setVisionFilter] = useState<VisionFilter>('all');
  // The hovered bar shows its tip; a selected (clicked) bar keeps its tip pinned to it until deselected.
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const hostRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const plotRef = useRef<SVGGElement>(null);
  const panRef = useRef<ChartPan | null>(null);
  /** The chart's sideways scroll, px (set by chart-pan, never by React). */
  const posRef = useRef(0);
  const maxScrollRef = useRef(0);
  /** The tip's bar, in chart px: x its centre, y just above it, half the column's half-width. */
  const tipAtRef = useRef<{ x: number; y: number; half: number } | null>(null);
  const [hostWidth, setHostWidth] = useState(0);

  /**
   * Keep the tip inside the bar graph area, next to its bar as the chart scrolls:
   * above the bar, slid sideways near an edge; beside the column when a tall bar
   * leaves no room above; hidden while its bar is scrolled out of view.
   */
  const placeTip = () => {
    const tip = tipRef.current;
    const host = hostRef.current;
    const at = tipAtRef.current;
    if (!tip || !host || !at) return;
    const hostW = host.clientWidth;
    const hostH = host.clientHeight;
    const x = at.x - posRef.current;
    if (x < 0 || x > hostW) {
      tip.style.visibility = 'hidden';
      return;
    }
    tip.style.visibility = '';
    // Measure from the left edge so the last spot doesn't squeeze (and wrap) the width
    tip.style.left = '0px';
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const GAP = 8;
    const INSET = BLEED / 2;
    const clampX = (v: number) => Math.max(INSET, Math.min(hostW - INSET - w, v));
    let left: number;
    let top: number;
    if (at.y - GAP - h >= 0) {
      left = clampX(x - w / 2);
      top = at.y - GAP - h;
    } else {
      const right = x + at.half + GAP;
      left = right + w <= hostW - INSET ? right : clampX(x - at.half - GAP - w);
      top = Math.max(0, Math.min(hostH - h, at.y));
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };
  const placeTipRef = useRef(placeTip);
  placeTipRef.current = placeTip;

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let raf = 0;
    let pending = 0;
    const ro = new ResizeObserver((entries) => {
      pending = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setHostWidth((prev) => (prev === pending ? prev : pending));
      });
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  // Reset filter if the picked vision was deleted
  const activeFilter: VisionFilter = useMemo(() => {
    if (visionFilter === 'all' || visionFilter === 'none') return visionFilter;
    return analytics.visions.some((v) => v.vision?.id === visionFilter) ? visionFilter : 'all';
  }, [analytics.visions, visionFilter]);

  const activeVisionSummary = useMemo(() => {
    if (activeFilter === 'all') return null;
    if (activeFilter === 'none') return analytics.visions.find((v) => v.vision === null) ?? null;
    return analytics.visions.find((v) => v.vision?.id === activeFilter) ?? null;
  }, [analytics.visions, activeFilter]);

  const bars = useMemo(
    () => chartProjectsFor(analytics, { visionFilter: activeFilter, includeEstimatedOnly: showEstimated }),
    [analytics, activeFilter, showEstimated],
  );

  const hasOverEstimate = useMemo(
    () => showEstimated && bars.some((b) => b.estimatedMinutes > 0 && Math.round(b.loggedMinutes) > Math.round(b.estimatedMinutes)),
    [bars, showEstimated],
  );

  const maxMinutes = useMemo(() => {
    let m = 0;
    for (const b of bars) {
      if (b.loggedMinutes > m) m = b.loggedMinutes;
      if (showEstimated && b.estimatedMinutes > m) m = b.estimatedMinutes;
    }
    return m;
  }, [bars, showEstimated]);

  const scale = useMemo(() => niceHourScale(maxMinutes, 4), [maxMinutes]);
  const hatchId = useId();

  const availableW = Math.max(320, hostWidth || 680);
  const innerAvailable = Math.max(160, availableW - PAD_L - PAD_R);
  const slotW = bars.length > 0 ? Math.max(MIN_SLOT_W, Math.min(MAX_SLOT_W, innerAvailable / bars.length)) : MIN_SLOT_W;
  const plotW = Math.max(innerAvailable, bars.length * slotW);
  const svgW = PAD_L + plotW + PAD_R;
  const barW = Math.min(44, Math.max(24, Math.round(slotW * 0.44)));
  const maxLabelChars = Math.max(9, Math.floor((slotW - 10) / 6.6));
  const baseline = PAD_T + INNER_H;

  const yOf = (minutes: number): number => {
    if (minutes <= 0 || scale.ceilingMinutes <= 0) return baseline;
    return baseline - (minutes / scale.ceilingMinutes) * INNER_H;
  };

  /** Where a column's drawing starts (the top of its bar or estimate frame). */
  const colTopOf = (row: ProjectHoursRow): number => {
    const loggedH = row.loggedMinutes > 0 ? Math.max(3, baseline - yOf(row.loggedMinutes)) : 0;
    const drawLoggedY = baseline - loggedH;
    if (!(showEstimated && row.estimatedMinutes > 0)) return drawLoggedY;
    return Math.min(drawLoggedY, baseline - Math.max(3, baseline - yOf(row.estimatedMinutes)));
  };

  // The view is the plot host; the chart inside it scrolls sideways (chart-pan), no scrollbar.
  const viewW = hostWidth || availableW;
  const maxScroll = Math.max(0, Math.round(svgW - viewW));
  maxScrollRef.current = maxScroll;
  const hasChart = bars.length > 0;
  const plotUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const plotId = `px-vh-plot-${plotUid}`;

  const selectedIdx = selectedId ? bars.findIndex((b) => b.project.id === selectedId) : -1;
  const hoverIdx = hoverId && !dragging ? bars.findIndex((b) => b.project.id === hoverId) : -1;
  const tipIdx = selectedIdx >= 0 ? selectedIdx : hoverIdx;
  const tipRow = tipIdx >= 0 ? bars[tipIdx] : null;
  tipAtRef.current = tipRow
    ? { x: PAD_L + (tipIdx + 0.5) * slotW, y: Math.max(0, colTopOf(tipRow) - 24), half: slotW / 2 - 4 }
    : null;

  /** Each end's glass shows while there is more of the chart past it. */
  const showEnds = (pos: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const max = maxScrollRef.current;
    svg.querySelector('.px-glass-end--l')?.setAttribute('data-on', pos > 0.5 ? '1' : '0');
    svg.querySelector('.px-glass-end--r')?.setAttribute('data-on', pos < max - 0.5 ? '1' : '0');
  };

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!hasChart || !svg) return;
    const pan = attachChartPan(svg, {
      max: () => maxScrollRef.current,
      onMove: (pos) => {
        posRef.current = pos;
        plotRef.current?.setAttribute('transform', `translate(${-pos} 0)`);
        showEnds(pos);
        placeTipRef.current();
      },
      onDrag: setDragging,
    });
    panRef.current = pan;
    return () => {
      pan.destroy();
      panRef.current = null;
    };
  }, [hasChart]);

  // the chart or its card changed width: keep the scroll in range; re-place what follows it
  useLayoutEffect(() => {
    plotRef.current?.setAttribute('transform', `translate(${-posRef.current} 0)`);
    panRef.current?.refresh();
    showEnds(posRef.current);
  });
  useLayoutEffect(() => {
    placeTip();
  });

  // a selected bar stays selected until it's clicked again, the chart's background
  // or anything outside the chart is pressed, or Escape
  useEffect(() => {
    if (!selectedId) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element && hostRef.current?.contains(e.target))) setSelectedId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedId(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [selectedId]);

  /** Bring a column fully into view (a bar focused by keyboard). */
  const revealColumn = (i: number) => {
    const pan = panRef.current;
    if (!pan || maxScroll <= 0) return;
    const left = PAD_L + i * slotW;
    const right = left + slotW;
    const pos = posRef.current;
    const margin = glassLen(viewW);
    if (left - pos < margin) pan.scrollTo(left - margin);
    else if (right - pos > viewW - margin) pan.scrollTo(right - viewW + margin);
  };

  const hasEstimatedProjects = analytics.totalEstimatedMinutes > 0;
  const toggleVision = (key: VisionFilter) => setVisionFilter((prev) => (prev === key ? 'all' : key));

  return (
    <div className="px-card px-vh" data-testid="vision-hours">
      <div className="px-card-title px-vh-head">
        <div className="px-vh-title-group">
          <span>{tr('Hours by vision & project')}</span>
          <span className="px-vh-total-pill" data-testid="vision-hours-total">
            {formatDayLogDuration(analytics.totalLoggedMinutes)} logged
            {showEstimated && analytics.totalEstimatedMinutes > 0 && (
              <> · {formatDayLogDuration(analytics.totalEstimatedMinutes)} est.</>
            )}
          </span>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={showEstimated}
          className="px-vh-toggle"
          data-testid="toggle-estimated-overlay"
          onClick={() => setShowEstimated((v) => !v)}
        >
          <span className={`px-vh-switch${showEstimated ? ' px-vh-switch--on' : ''}`} aria-hidden="true" />
          <span>Overlay estimated hours</span>
        </button>
      </div>

      <div className="px-vh-body">
        {analytics.visions.length === 0 ? (
          <div className="px-vh-empty px-muted">
            {hydrated ? tr('No visions yet — create a vision on the Vision screen to track cumulative hours.') : 'Loading…'}
          </div>
        ) : (
          <>
            <div className="px-vh-visions" role="group" aria-label={tr('Cumulative logged hours by vision')} data-testid="vision-hours-summary">
              {analytics.visions.map((v) => {
                const key: VisionFilter = v.vision ? v.vision.id : 'none';
                const selected = activeFilter === key;
                const colour = visionColour(v.vision);
                const share = Math.round(v.sharePercent);
                const title = v.vision?.title || tr('No vision');
                return (
                  <button
                    key={key}
                    type="button"
                    className="px-vh-vcard"
                    data-state={selected ? 'on' : undefined}
                    data-empty={v.loggedMinutes <= 0 ? 'true' : undefined}
                    aria-pressed={selected}
                    data-testid={`vision-hours-${key}`}
                    style={selected ? { borderColor: colour, boxShadow: `0 0 0 1px ${colour}` } : undefined}
                    onClick={() => toggleVision(key)}
                  >
                    <div className="px-vh-vtop">
                      <VisionMark colour={colour} />
                      <span className="px-vh-vname">{title}</span>
                      {analytics.totalLoggedMinutes > 0 && (
                        <span className="px-vh-vshare">{share}%</span>
                      )}
                    </div>
                    <div className="px-vh-vval" data-testid={`vision-hours-total-${key}`}>
                      {formatDayLogDuration(v.loggedMinutes)}
                    </div>
                    <div className="px-vh-vmeta">
                      {plural(v.projects.length, 'project')}
                      {showEstimated && v.estimatedMinutes > 0 && (
                        <> · {formatDayLogDuration(v.estimatedMinutes)} est.</>
                      )}
                    </div>
                    <span className="px-vh-vbar" aria-hidden="true">
                      <span style={{ width: `${v.sharePercent}%`, background: colour }} />
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="px-vh-chart-sec">
              <div className="px-vh-subbar">
                <div className="px-vh-subleft">
                  <span className="px-vh-sublabel">
                    {activeVisionSummary
                      ? `${activeVisionSummary.vision?.title || tr('No vision')}${tr(' · project hours')}`
                      : tr('Logged hours per project')}
                  </span>
                  {activeVisionSummary && (
                    <button
                      type="button"
                      className="px-vh-clear"
                      data-testid="vision-hours-clear-filter"
                      onClick={() => setVisionFilter('all')}
                    >
                      {tr('Show all visions')}
                    </button>
                  )}
                </div>

                <div className="px-vh-legend" aria-hidden="true">
                  <span className="px-vh-leg-item">
                    <span className="px-vh-leg-swatch px-vh-leg-swatch--solid" />
                    Logged
                  </span>
                  {showEstimated && (
                    <span className="px-vh-leg-item" data-testid="estimated-overlay-legend">
                      <span className="px-vh-leg-swatch px-vh-leg-swatch--est" />
                      Estimated
                    </span>
                  )}
                  {hasOverEstimate && (
                    <span className="px-vh-leg-item">
                      <span className="px-vh-leg-swatch px-vh-leg-swatch--over" />
                      Over estimate
                    </span>
                  )}
                </div>
              </div>

              <div
                className="px-vh-plot-host"
                ref={hostRef}
                onMouseLeave={() => setHoverId(null)}
              >
                {bars.length === 0 ? (
                  <div className="px-vh-chart-empty px-muted" data-testid="project-hours-empty">
                    {activeVisionSummary
                      ? tr('No logged hours under this vision yet.')
                      : hasEstimatedProjects && !showEstimated
                        ? tr('No hours logged yet. Enable “Overlay estimated hours” to view planned project estimates.')
                        : tr('No hours logged yet — clock in on a task to see project totals here.')}
                  </div>
                ) : (
                  <div className="px-vh-scroll">
                    <svg
                      ref={svgRef}
                      className={`px-vh-svg${maxScroll > 0 ? ' px-vh-svg--pan' : ''}`}
                      width={viewW}
                      height={CHART_H}
                      viewBox={`0 0 ${viewW} ${CHART_H}`}
                      data-scroll-max={maxScroll}
                      onClick={(e) => {
                        // the chart's background (not a bar): deselect
                        if (!(e.target as Element).closest('.px-vh-col')) setSelectedId(null);
                      }}
                      role="img"
                      aria-label={
                        showEstimated
                          ? tr('Bar chart of cumulative logged hours per project with estimated hours overlaid')
                          : tr('Bar chart of cumulative logged hours per project')
                      }
                      data-testid="project-hours-chart"
                    >
                      <defs>
                        <pattern id={hatchId} width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
                          <line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.16" />
                        </pattern>
                      </defs>

                      {/* Everything that scrolls sideways (moved by chart-pan; the glass ends copy it) */}
                      <g id={plotId} ref={plotRef} className="px-vh-plot">
                      {/* Horizontal gridlines + Y-axis labels */}
                      {scale.ticks.map((t) => {
                        const y = yOf(t);
                        const isBase = t === 0;
                        return (
                          <g key={t}>
                            <line
                              x1={PAD_L}
                              y1={y}
                              x2={PAD_L + plotW}
                              y2={y}
                              className={isBase ? 'px-vh-axis' : 'px-vh-grid'}
                            />
                            <text x={PAD_L - 8} y={y + 3.5} textAnchor="end" className="px-vh-ytick">
                              {formatAxisMinutes(t, scale.ceilingMinutes)}
                            </text>
                          </g>
                        );
                      })}

                      {/* Project columns */}
                      {bars.map((row, i) => {
                        const cx = PAD_L + (i + 0.5) * slotW;
                        const colour = visionColour(row.vision);
                        const loggedY = yOf(row.loggedMinutes);
                        const rawLoggedH = baseline - loggedY;
                        const loggedH = row.loggedMinutes > 0 ? Math.max(3, rawLoggedH) : 0;
                        const drawLoggedY = baseline - loggedH;

                        const hasEst = showEstimated && row.estimatedMinutes > 0;
                        const estY = hasEst ? yOf(row.estimatedMinutes) : baseline;
                        const estH = hasEst ? Math.max(3, baseline - estY) : 0;
                        const drawEstY = baseline - estH;
                        const estW = barW + 8;
                        const over = hasEst && Math.round(row.loggedMinutes) > Math.round(row.estimatedMinutes);

                        const topY = hasEst ? Math.min(drawLoggedY, drawEstY) : drawLoggedY;
                        const [line1, line2] = wrapLabel(row.project.title || tr('Untitled project'), maxLabelChars);
                        const isHovered = i === hoverIdx;
                        const isSelected = i === selectedIdx;

                        const variance = estimateVarianceText(row.loggedMinutes, row.estimatedMinutes);
                        const aria = [
                          row.project.title || tr('Untitled project'),
                          `${formatDayLogDuration(row.loggedMinutes)} logged`,
                          row.estimatedMinutes > 0 ? `${formatDayLogDuration(row.estimatedMinutes)} estimated` : 'no estimate',
                          variance,
                        ]
                          .filter(Boolean)
                          .join(', ');

                        const id = row.project.id;
                        const toggleSelected = () => setSelectedId((prev) => (prev === id ? null : id));

                        return (
                          <g
                            key={id}
                            className="px-vh-col"
                            data-testid={`project-hours-bar-${id}`}
                            data-hovered={isHovered ? 'true' : undefined}
                            data-selected={isSelected ? 'true' : undefined}
                            tabIndex={0}
                            role="graphics-symbol"
                            aria-label={isSelected ? `${aria}, selected` : aria}
                            onMouseEnter={() => setHoverId(id)}
                            onFocus={() => {
                              setHoverId(id);
                              revealColumn(i);
                            }}
                            onBlur={() => setHoverId((prev) => (prev === id ? null : prev))}
                            onClick={toggleSelected}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleSelected();
                              }
                            }}
                          >
                            {/* Hover column highlight */}
                            <rect
                              x={cx - slotW / 2 + 4}
                              y={PAD_T - 14}
                              width={slotW - 8}
                              height={INNER_H + 14}
                              rx={7}
                              className="px-vh-col-bg"
                            />

                            {/* Estimated hours overlay (behind/around logged bar so both read cleanly) */}
                            {hasEst && (
                              <g
                                className="px-vh-est-group"
                                data-testid={`project-hours-estimated-${row.project.id}`}
                                style={{ color: colour }}
                              >
                                <rect
                                  x={cx - estW / 2}
                                  y={drawEstY}
                                  width={estW}
                                  height={estH}
                                  rx={5}
                                  fill={colour}
                                  fillOpacity={0.1}
                                  className="px-vh-est-fill"
                                />
                                <rect
                                  x={cx - estW / 2}
                                  y={drawEstY}
                                  width={estW}
                                  height={estH}
                                  rx={5}
                                  fill={`url(#${hatchId})`}
                                  stroke={colour}
                                  strokeWidth={1.35}
                                  strokeDasharray="4 3"
                                  strokeOpacity={0.75}
                                  className="px-vh-est-box"
                                />
                              </g>
                            )}

                            {/* Logged hours solid bar */}
                            {loggedH > 0 && (
                              <rect
                                x={cx - barW / 2}
                                y={drawLoggedY}
                                width={barW}
                                height={loggedH}
                                rx={4}
                                fill={colour}
                                className="px-vh-bar"
                                data-testid={`project-hours-logged-${row.project.id}`}
                              />
                            )}

                            {/* Benchmark cap line at exact estimated height (drawn ON TOP so overrun is unmistakable) */}
                            {hasEst && (
                              <line
                                x1={cx - estW / 2 - 2}
                                y1={drawEstY}
                                x2={cx + estW / 2 + 2}
                                y2={drawEstY}
                                stroke={over ? 'var(--px-amber)' : 'var(--px-ink)'}
                                strokeWidth={2.2}
                                strokeLinecap="round"
                                className="px-vh-est-cap"
                              />
                            )}

                            {/* Direct value label above bar */}
                            <text x={cx} y={topY - 8} textAnchor="middle" className={`px-vh-val${over ? ' px-vh-val--over' : ''}`}>
                              <tspan>{shortBarLabel(row.loggedMinutes)}</tspan>
                              {hasEst && slotW >= 84 && (
                                <tspan className="px-vh-val-est"> / {shortBarLabel(row.estimatedMinutes)}</tspan>
                              )}
                            </text>

                            {/* Vision dot + Project label below baseline */}
                            <g transform={`translate(${cx}, ${baseline + 15})`}>
                              <text textAnchor="middle" className="px-vh-xlbl">
                                <tspan x={0} dy={0}>{line1}</tspan>
                                {line2 && <tspan x={0} dy={13}>{line2}</tspan>}
                              </text>
                            </g>
                          </g>
                        );
                      })}
                      </g>
                      {maxScroll > 0 && <ChartGlassEnds uid={plotUid} href={plotId} width={viewW} height={CHART_H} />}
                    </svg>
                  </div>
                )}

                {tipRow && (
                  <div
                    ref={tipRef}
                    className={`px-vh-tip px-vh-tip--placed${selectedIdx >= 0 ? ' px-vh-tip--pinned' : ''}`}
                    role="tooltip"
                    data-testid="project-hours-tip"
                    data-pinned={selectedIdx >= 0 ? 'true' : undefined}
                  >
                    <div className="px-vh-tip-head">
                      <span className="px-vh-tip-dot" style={{ background: visionColour(tipRow.vision) }} />
                      <b>{tipRow.project.title || tr('Untitled project')}</b>
                    </div>
                    {tipRow.vision && <span className="px-vh-tip-vis">{tipRow.vision.title}</span>}
                    <div className="px-vh-tip-row">
                      <span>Logged</span>
                      <strong>{formatDayLogDuration(tipRow.loggedMinutes)}</strong>
                    </div>
                    <div className="px-vh-tip-row">
                      <span>Estimated</span>
                      <strong>
                        {tipRow.estimatedMinutes > 0 ? formatDayLogDuration(tipRow.estimatedMinutes) : 'None'}
                      </strong>
                    </div>
                    {tipRow.estimatedMinutes > 0 && (
                      <div className={`px-vh-tip-note${Math.round(tipRow.loggedMinutes) > Math.round(tipRow.estimatedMinutes) ? ' px-vh-tip-note--over' : ''}`}>
                        {estimateVarianceText(tipRow.loggedMinutes, tipRow.estimatedMinutes)}
                      </div>
                    )}
                    {tipRow.budgetMinutes > 0 && (
                      <div className="px-vh-tip-sub" data-testid="project-hours-estimate-source">
                        {tipRow.budgetMinutes >= tipRow.taskEstimateMinutes
                          ? `Hours budget${tipRow.taskEstimateMinutes > 0 ? `${tr(' · tasks ')}${formatDayLogDuration(tipRow.taskEstimateMinutes)}` : ''}`
                          : `${tr('Tasks · budget ')}${formatDayLogDuration(tipRow.budgetMinutes)}`}
                      </div>
                    )}
                    {tipRow.unestimatedTaskCount > 0 && (
                      <div className="px-vh-tip-sub">
                        {plural(tipRow.unestimatedTaskCount, 'task')} without estimate
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
