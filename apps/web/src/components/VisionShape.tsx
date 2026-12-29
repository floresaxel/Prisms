/**
 * The "Shape" card on Plan › Vision: a chart of everything under the selected
 * vision (layout and counting rules in ../vision-shape), drawn as an icicle by
 * default or as a pentagon sunburst (./VisionSunburst). The view toggle is remembered per
 * device; the measure, zoom, pin, summary and detail line are shared by both.
 *
 * Read-only by design. It answers "where is the work under this vision?", and
 * every edit stays on the screen that owns that level: a block's detail line
 * links to the Roadmap screen rather than growing its own controls.
 *
 * Interaction: click a block to zoom into it (it becomes the full-width top
 * row), click the top row or press Esc to go back up, and click a task to pin
 * its details and open its details card. The width toggle changes what a block's size stands for; the bar
 * along each block's bottom edge is always "% done".
 */
import { useCallback, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';

import { ancestorsOf, type TreeIndex } from '@prisms/core';
import { Ic } from '@prisms/ui';

import { formatMinutes } from '../format';
import {
  buildShape,
  cellStat,
  donePercent,
  donePercentLabel,
  findInShape,
  layoutShape,
  roadmapOf,
  readShapeView,
  rowLabels,
  SHAPE_METRICS,
  SHAPE_VIEWS,
  shapeDefinition,
  shapeValue,
  trailOf,
  typeLabel,
  writeShapeView,
  type ShapeMetric,
  type ShapeNode,
  type ShapeView,
} from '../vision-shape';
import { useStepsByTask } from '../task-steps';

import { useTabSwap } from './tabSwap';
import { VisionSunburst } from './VisionSunburst';
import { tr } from '../terms';

/** Row pitch: a 44px block plus a 4px gap, matched by `.px-shape-cell` in theme.css. */
const ROW = 48;
/** Below this many pixels a block drops its text and is just colour. */
const TIGHT_PX = 64;

/** The chart's blocks, kept with the shape they were laid out from: hovering one draws the chart again, but does not move it. */
const layouts = new WeakMap<ShapeNode, Partial<Record<ShapeMetric, ReturnType<typeof layoutShape>>>>();
function laidOut(focus: ShapeNode, metric: ShapeMetric) {
  let of = layouts.get(focus);
  if (!of) layouts.set(focus, (of = {}));
  return (of[metric] ??= layoutShape(focus, metric));
}
const plural = (n: number, word: string) => tr(`${n} ${word}${n === 1 ? '' : 's'}`);

export function VisionShape({
  shape: given,
  tree,
  visionId,
  color,
  onNavigate,
  onOpenTask,
  onAddPrism,
  addingPrism = false,
}: {
  /** The vision's shape, when the caller has built it already (from the same tree and steps). */
  shape?: ShapeNode | null;
  tree: TreeIndex;
  visionId: string;
  /** The vision's solid colour (hex). Every block is a tint of it. */
  color: string;
  onNavigate: (href: string) => void;
  /** Open a task's details card; clicking a task block also does this. */
  onOpenTask?: (taskId: string) => void;
  /** Inline "Add prism" callback when layers/prisms are missing. */
  onAddPrism?: (title: string) => void | Promise<void>;
  addingPrism?: boolean;
}) {
  const steps = useStepsByTask();
  const shape = useMemo(() => (given !== undefined ? given : buildShape(tree, visionId, steps)), [given, tree, visionId, steps]);
  const [metric, setMetricState] = useState<ShapeMetric>('open');
  const [view, setViewState] = useState<ShapeView>(readShapeView);
  const [addingOpen, setAddingOpen] = useState(false);
  const [prismTitle, setPrismTitle] = useState('');
  // The chart blurs out and back in on a view or metric switch (tabSwap.ts).
  const [chartRef, swapChart] = useTabSwap();
  const setView = (v: ShapeView) => {
    if (v === view) return;
    swapChart(() => setViewState(v));
    writeShapeView(v);
  };
  const setMetric = (m: ShapeMetric) => {
    if (m === metric) return;
    // The sunburst moves every slice to its new size itself (sunburstMotion), so
    // it skips the blur; the icicle's blocks just jump, so the blur covers them.
    if (view === 'sunburst') setMetricState(m);
    else swapChart(() => setMetricState(m));
  };
  const sizeWord = view === 'icicle' ? 'width' : 'size';
  const [focusId, setFocusId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);

  // Labels only fit blocks wide enough to hold them, so the chart needs its
  // own width in pixels. 0 = not measured yet: draw every label. A callback ref
  // rather than an effect, because the chart mounts late (after the empty state)
  // when a vision's first task arrives.
  const [chartW, setChartW] = useState(0);
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let pending = 0;
    const ro = new ResizeObserver(([entry]) => {
      pending = Math.round(entry?.contentRect.width ?? 0);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setChartW((prev) => (prev === pending ? prev : pending));
      });
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  if (!shape) return null;

  // A focused, hovered or pinned node can vanish under us (deleted, or synced
  // away). Each falls back rather than pointing at nothing.
  const focus = (focusId && findInShape(shape, focusId)) || shape;
  const hovered = hoverId ? findInShape(focus, hoverId) : null;
  const pinned = pinnedId ? findInShape(focus, pinnedId) : null;
  const shown = hovered ?? pinned ?? focus;

  const zoomTo = (item: ShapeNode) => {
    setFocusId(item === shape ? null : item.node.id);
    setPinnedId(null);
    setHoverId(null);
  };

  const onCell = (item: ShapeNode) => {
    if (item === focus) {
      if (focus.parent) zoomTo(focus.parent);
    } else if (item.children.length > 0) {
      zoomTo(item);
    } else {
      setPinnedId(pinnedId === item.node.id ? null : item.node.id);
      if (item.node.node_type === 'task') onOpenTask?.(item.node.id);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && focus.parent) {
      e.stopPropagation();
      zoomTo(focus.parent);
    }
  };

  const head = (
    <div className="px-shape-head">
      <b>Shape</b>
      <div className="px-vd-units px-shape-views" role="radiogroup" aria-label="View">
        {SHAPE_VIEWS.map((v) => (
          <button
            key={v.value}
            type="button"
            role="radio"
            aria-checked={view === v.value}
            className={`px-vd-unit${view === v.value ? ' px-vd-unit--on' : ''}`}
            data-testid={`shape-view-${v.value}`}
            onClick={() => setView(v.value)}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div className="px-head-actions">
        <span className="px-shape-by">{view === 'icicle' ? 'Width by' : 'Size by'}</span>
        <div className="px-vd-units" role="radiogroup" aria-label={view === 'icicle' ? 'Width by' : 'Size by'}>
          {SHAPE_METRICS.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={metric === m.value}
              className={`px-vd-unit${metric === m.value ? ' px-vd-unit--on' : ''}`}
              data-testid={`shape-metric-${m.value}`}
              onClick={() => setMetric(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  const rootDef = shapeDefinition(shape);
  const focusDef = shapeDefinition(focus);
  const cells = laidOut(focus, metric);
  const rows = rowLabels(cells);
  const style = { '--px-shape-c': color } as CSSProperties;

  async function submitPrism() {
    const trimmed = prismTitle.trim();
    if (!trimmed || addingPrism || !onAddPrism) return;
    await onAddPrism(trimmed);
    setPrismTitle('');
    setAddingOpen(false);
  }

  return (
    <div
      className="px-mgr-card px-shape"
      data-testid="vis-shape"
      data-shape-stage={rootDef.stage}
      style={style}
      onKeyDown={onKeyDown}
    >
      {head}

      <Trail focus={focus} onZoom={zoomTo} />
      <div ref={chartRef}>
        <Note focus={focus} metric={metric} sizeWord={sizeWord} />

        {view === 'sunburst' ? (
          <VisionSunburst
            focus={focus}
            metric={metric}
            hovered={hovered}
            pinned={pinned}
            onSlice={onCell}
            onHover={setHoverId}
          />
        ) : (
          <div className="px-shape-body">
            <div className="px-shape-gutter" aria-hidden="true" style={{ height: rows.length * ROW - 4 }}>
              {rows.map((label, i) => (
                <span key={i} style={{ top: i * ROW }}>
                  {label}
                </span>
              ))}
            </div>
            <div
              ref={measure}
              className="px-shape-chart"
              role="group"
              aria-label={`Shape of ${focus.node.title}`}
              style={{ height: rows.length * ROW - 4 }}
            >
              {cells.map(({ item, x, w, row }) => {
                const n = item.node;
                // The focus is drawn even when it is worth nothing under this metric,
                // so a fully-done branch still says what it is.
                const off = w <= 0 && item !== focus;
                const tight = chartW > 0 && w * chartW < TIGHT_PX;
                const stat = cellStat(item, metric);
                const done = n.node_type === 'task' && n.completed_at !== null;
                const softRoot = item === focus && focusDef.stage < 3;
                const cellStyle: CSSProperties = {
                  left: `${x * 100}%`,
                  width: `max(0px, calc(${w * 100}% - 2px))`,
                  top: row * ROW,
                  ...(softRoot ? ({ '--px-shape-blur': `${focusDef.icicleBlur}px` } as CSSProperties) : {}),
                };
                const orSuffix = item.or ? (item.or.leading ? ' (OR plan, leading)' : ' (OR plan, alternate)') : '';
                return (
                  <button
                    key={n.id}
                    type="button"
                    className={
                      `px-shape-cell px-shape-cell--${n.node_type}` +
                      (done ? ' px-shape-cell--done' : '') +
                      (softRoot ? ` px-shape-cell--soft px-shape-cell--stage-${focusDef.stage}` : '') +
                      (item.or ? ' px-shape-cell--or' + (item.or.leading ? ' px-shape-cell--or-lead' : ' px-shape-cell--or-alt') : '') +
                      (tight ? ' px-shape-cell--tight' : '') +
                      (off ? ' px-shape-cell--off' : '') +
                      (pinned === item ? ' px-shape-cell--pinned' : '')
                    }
                    data-testid={`shape-cell-${n.id}`}
                    data-row={row}
                    data-stage={softRoot ? focusDef.stage : undefined}
                    data-blur={softRoot ? focusDef.icicleBlur : undefined}
                    data-or-group={item.or?.groupId}
                    data-or-leading={item.or ? String(item.or.leading) : undefined}
                    tabIndex={off ? -1 : undefined}
                    aria-hidden={off || undefined}
                    aria-label={`${typeLabel(n.node_type)} ${n.title}: ${stat}${orSuffix}`}
                    title={n.title}
                    style={cellStyle}
                    onClick={() => onCell(item)}
                    onMouseEnter={() => setHoverId(n.id)}
                    onMouseLeave={() => setHoverId(null)}
                    onFocus={() => setHoverId(n.id)}
                    onBlur={() => setHoverId(null)}
                  >
                    <span className="px-shape-t">
                      {item.or && (
                        <span className={item.or.leading ? 'px-or-badge px-or-badge--lead' : 'px-or-badge'}>
                          {item.or.leading ? 'OR · Leading' : 'OR'}
                        </span>
                      )}
                      {n.title}
                    </span>
                    <span className="px-shape-s">{stat}</span>
                    <span className="px-shape-bar" style={{ width: `${donePercent(item)}%` }} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {rootDef.stage < 3 && (
        <div className="px-shape-layerbar" data-testid="shape-missing-bar">
          <span className="px-shape-layer-msg">
            {rootDef.stage === 0
              ? tr('No prisms yet — the vision shape sharpens as you add prisms, projects, and tasks.')
              : rootDef.stage === 1
                ? tr('Prisms added — add projects and tasks to sharpen further.')
                : tr('Projects added — add tasks inside a project for full definition.')}
          </span>
          {addingOpen && onAddPrism ? (
            <div className="px-shape-addform" data-testid="shape-add-prism-form">
              <input
                className="px-input px-shape-add-in"
                data-testid="shape-add-prism-input"
                placeholder="Prism name…"
                aria-label="New prism name"
                autoFocus
                value={prismTitle}
                onChange={(e) => setPrismTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void submitPrism();
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setAddingOpen(false);
                    setPrismTitle('');
                  }
                }}
              />
              <button
                type="button"
                className="px-btn px-btn--sm px-btn--primary"
                data-testid="shape-add-prism-submit"
                disabled={addingPrism || prismTitle.trim() === ''}
                onClick={() => void submitPrism()}
              >
                Add
              </button>
              <button
                type="button"
                className="px-btn px-btn--sm"
                data-testid="shape-add-prism-cancel"
                onClick={() => {
                  setAddingOpen(false);
                  setPrismTitle('');
                }}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="px-btn px-btn--sm"
              data-testid="shape-add-prism"
              onClick={() => {
                if (onAddPrism) setAddingOpen(true);
                else onNavigate('/roadmap');
              }}
            >
              <Ic name="plus" /> Add prism
            </button>
          )}
        </div>
      )}

      <Detail item={shown} tree={tree} onNavigate={onNavigate} />
    </div>
  );
}

/**
 * The path from the vision down to the focus: the way around the chart. Every
 * step above the focus is a link that zooms back to it; the focus itself is
 * where you are. Plain text, so it stays quiet; each step's level is in its
 * accessible name and tooltip.
 */
function Trail({ focus, onZoom }: { focus: ShapeNode; onZoom: (item: ShapeNode) => void }) {
  return (
    <nav className="px-shape-trail" data-testid="shape-trail" aria-label={tr('Where you are in this vision')}>
      {trailOf(focus).map((n, i) => {
        const here = n === focus;
        return (
          <span key={n.node.id} className="px-shape-step">
            {i > 0 && <Ic name="chevd" className="px-ic px-shape-sep" />}
            <button
              type="button"
              className={`px-shape-crumb${here ? ' px-shape-crumb--here' : ''}`}
              data-testid={`shape-crumb-${n.node.id}`}
              aria-current={here ? 'location' : undefined}
              disabled={here}
              aria-label={`${typeLabel(n.node.node_type)} ${n.node.title}`}
              title={here ? undefined : `Back to ${typeLabel(n.node.node_type).toLowerCase()} ${n.node.title}`}
              onClick={() => onZoom(n)}
            >
              <span className="px-shape-crumb-t">{n.node.title}</span>
            </button>
          </span>
        );
      })}
    </nav>
  );
}

/**
 * A line under the path ONLY when the chart cannot show something on its own:
 * open tasks with no estimate under "Time left", or nothing left to draw.
 */
function Note({
  focus,
  metric,
  sizeWord,
}: {
  focus: ShapeNode;
  metric: ShapeMetric;
  sizeWord: string;
}) {
  let text: string | null = null;
  if (focus.tasks === 0) {
    if (focus.parent && focus.children.length === 0) {
      text =
        focus.node.node_type === 'roadmap'
          ? tr('This prism has no projects yet.')
          : tr('No tasks inside this branch yet.');
    }
  } else if (shapeValue(focus, metric) <= 0) {
    const childrenTotal = focus.children.reduce((s, c) => s + shapeValue(c, metric), 0);
    if (metric === 'time' && focus.openTasks > 0) {
      text = tr('None of the open tasks here has an estimate yet, so there is no time to show.');
    } else if (focus.node.node_type === 'vision' && focus.openTasks === 0 && childrenTotal > 0) {
      text = 'The leading OR path is complete; alternate OR paths still have open work.';
    } else {
      text = 'Everything here is done.';
    }
  } else if (metric === 'time' && focus.openUnestimated > 0) {
    const n = focus.openUnestimated;
    text = `${plural(n, tr('open task'))} ${n === 1 ? 'has' : 'have'} no estimate, so ${n === 1 ? 'it is' : 'they are'} not shown at this ${sizeWord}.`;
  }
  return text ? (
    <p className="px-shape-note" data-testid="shape-note">
      {text}
    </p>
  ) : null;
}

/** The strip under the chart: whatever is hovered, else pinned, else in focus. */
function Detail({ item, tree, onNavigate }: { item: ShapeNode; tree: TreeIndex; onNavigate: (href: string) => void }) {
  const n = item.node;
  const def = shapeDefinition(item);
  let nums: string;
  if (n.node_type === 'task') {
    const est = n.estimate_minutes === null ? 'no estimate' : `${formatMinutes(n.estimate_minutes)} estimated`;
    nums = `${n.completed_at !== null ? 'Done' : 'Open'} · ${est}`;
  } else if (item.tasks === 0) {
    const parts =
      n.node_type === 'vision'
        ? [plural(def.roadmaps, 'prism'), plural(def.projects, 'project'), tr('0 tasks')]
        : n.node_type === 'roadmap'
          ? [plural(def.projects, 'project'), tr('0 tasks')]
          : [tr('0 tasks')];
    nums = parts.join(' · ');
  } else {
    const parts = [
      plural(item.tasks, 'task'),
      `${item.tasks - item.openTasks} done`,
      `${formatMinutes(item.openMinutes)} estimated left` +
        (item.openUnestimated > 0 ? ` (+${item.openUnestimated} unestimated)` : ''),
      `${donePercentLabel(item)}% complete`,
    ];
    nums = parts.join(' · ');
  }
  const roadmap = roadmapOf(item);
  const implicitRoadmap = !roadmap
    ? ancestorsOf(tree, n.id).find((a) => a.node_type === 'roadmap') ?? null
    : null;
  const openHref = roadmap ? `/roadmap#${roadmap.node.id}` : implicitRoadmap ? `/roadmap#${implicitRoadmap.id}` : null;
  const openLabel = roadmap ? (roadmap === item ? tr('Open roadmap') : tr('Open its roadmap')) : tr('Open projects flow');
  return (
    <div className="px-shape-detail" data-testid="shape-detail">
      <span className="px-shape-kind">{typeLabel(n.node_type)}</span>
      <span className="px-shape-name">{n.title}</span>
      {item.or && (
        <span
          className={item.or.leading ? 'px-or-badge px-or-badge--lead' : 'px-or-badge'}
          data-testid="shape-detail-or"
        >
          {item.or.leading ? 'OR · Leading path' : 'OR · Alternate path'}
        </span>
      )}
      <span className="px-shape-nums">{nums}</span>
      {openHref && (
        <button
          type="button"
          className="px-btn px-btn--sm px-shape-open"
          data-testid="shape-open-roadmap"
          onClick={() => onNavigate(openHref)}
        >
          <Ic name="route" /> {openLabel}
        </button>
      )}
    </div>
  );
}
