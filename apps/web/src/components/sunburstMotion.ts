/**
 * The pentagon sunburst's motion (./VisionSunburst draws the chart).
 *
 * React renders one `<g data-node>` per node of the vision, drawn or not, with
 * everything a reader or a test needs (role, label, ring, classes); this hook
 * owns only the geometry: each frame it writes the slices' `d` straight onto
 * those paths, so a 60 fps tween never re-renders React. Labels are React's too,
 * laid out for the resting state, and hidden while anything moves
 * (`data-moving` on the svg).
 *
 * Every node always has a slot (vision-shape's `sunburstSlots`): where it sits
 * for the current focus and measure. A change of focus, of measure, or of the
 * data tweens each node from where it is drawn now to its new slot:
 * - zoom in: the branch clicked opens out to the whole outline while its ring
 *   slides down into the centre, and the branches beside it sweep away to the
 *   top point; zooming out runs the same the other way;
 * - a new measure: every slice moves from its old span to its new one, and a
 *   branch worth nothing shrinks to zero instead of popping out;
 * - a synced edit: the same, so live data never jumps.
 * The first paint of a vision sweeps the rings out clockwise from the top point,
 * each one after the ring inside it, then fills the done bands.
 *
 * Under `prefers-reduced-motion`, or with no requestAnimationFrame, every change
 * is painted at once.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';

import { pentagonBandPath, pentagonPoint, type SunburstSlot } from '../vision-shape';

/** The chart's box and rings, in SVG user units. */
export interface SunburstGeometry {
  readonly cx: number;
  readonly cy: number;
  readonly inner: number;
  readonly outer: number;
  readonly gap: number;
  readonly maxBand: number;
  /** The done band along a slice's outer edge. */
  readonly edge: number;
  /** The centre pentagon, and its done band. */
  readonly coreR: number;
  readonly coreEdge: number;
}

/** A zoom, a new measure or a data change. */
const MOVE_MS = 700;
/** The entrance. */
const ENTER_MS = 1300;
/** Entrance timeline (in units of one ring's sweep): each ring starts this much after the one inside it… */
const STAGGER = 0.13;
/** …takes this long to sweep round… */
const SWEEP = 0.5;
/** …and its done bands start filling this much after it starts. */
const FILL_LAG = 0.3;
/** How far the hovered slice lifts out, along its middle. */
const LIFT = 5;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function canAnimate(): boolean {
  if (typeof requestAnimationFrame !== 'function') return false;
  return !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

const sameSlots = (a: ReadonlyMap<string, SunburstSlot>, b: ReadonlyMap<string, SunburstSlot>): boolean => {
  if (a.size !== b.size) return false;
  for (const [id, s] of b) {
    const o = a.get(id);
    if (!o || Math.abs(o.t0 - s.t0) > 1e-9 || Math.abs(o.t1 - s.t1) > 1e-9 || o.ring !== s.ring) return false;
  }
  return true;
};

interface CachedNodeDom {
  id: string;
  g: SVGGElement;
  seg: SVGPathElement | null;
  bar: SVGPathElement | null;
}

interface Motion {
  root: string | null;
  /** What is painted now. */
  drawn: Map<string, SunburstSlot>;
  rings: number;
  core: number;
  /** Where it is heading. */
  target: ReadonlyMap<string, SunburstSlot>;
  targetRings: number;
  targetCore: number;
  tween: { from: Map<string, SunburstSlot>; rings: number; core: number; start: number } | null;
  enterStart: number | null;
  raf: number;
  domNodes: CachedNodeDom[];
  coreDone: SVGPathElement | null;
}

/**
 * Paints `svg`'s slices for `slots` (every node's slot), `rings` rings, and a
 * centre `core` (0–1) done, tweening from whatever is on screen. `done` holds
 * each node's done share (0–1), for the band on its outer edge. A new `rootId`
 * (another vision) plays the entrance.
 */
export function useSunburstMotion(
  svgRef: RefObject<SVGSVGElement | null>,
  geo: SunburstGeometry,
  slots: ReadonlyMap<string, SunburstSlot>,
  rings: number,
  core: number,
  done: ReadonlyMap<string, number>,
  rootId: string,
): void {
  const ref = useRef<Motion>({
    root: null,
    drawn: new Map(),
    rings,
    core,
    target: slots,
    targetRings: rings,
    targetCore: core,
    tween: null,
    enterStart: null,
    raf: 0,
    domNodes: [],
    coreDone: null,
  });

  // Runs after EVERY render: React may have added nodes (a synced task) that
  // need painting, and a hover re-render must not stall a tween in flight.
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const m = ref.current;
    const now = performance.now();
    const animate = canAnimate();

    m.domNodes = [...svg.querySelectorAll<SVGGElement>('g[data-node]')].map((g) => ({
      id: g.getAttribute('data-node')!,
      g,
      seg: g.querySelector<SVGPathElement>('.px-sun-seg'),
      bar: g.querySelector<SVGPathElement>('.px-sun-edge'),
    }));
    m.coreDone = svg.querySelector<SVGPathElement>('.px-sun-core-done');

    if (m.root !== rootId) {
      m.root = rootId;
      m.drawn = new Map(slots);
      m.rings = rings;
      m.core = core;
      m.tween = null;
      m.enterStart = animate ? now : null;
    } else if (!sameSlots(m.target, slots) || m.targetRings !== rings || m.targetCore !== core) {
      if (animate) m.tween = { from: new Map(m.drawn), rings: m.rings, core: m.core, start: now };
      else {
        m.drawn = new Map(slots);
        m.rings = rings;
        m.core = core;
      }
    }
    m.target = slots;
    m.targetRings = rings;
    m.targetCore = core;

    const frame = (t: number) => {
      const moving = advance(m, t);
      paint(m, geo, done, t);
      if (moving) m.raf = requestAnimationFrame(frame);
      else {
        m.raf = 0;
        svg.removeAttribute('data-moving');
      }
    };
    if (m.tween || m.enterStart !== null) {
      svg.setAttribute('data-moving', '');
      frame(now);
    } else {
      paint(m, geo, done, now);
    }
    return () => {
      if (m.raf) cancelAnimationFrame(m.raf);
      m.raf = 0;
    };
  });
}

/** Moves `drawn` along the tween; true while anything is still moving. */
function advance(m: Motion, now: number): boolean {
  let moving = false;
  if (m.tween) {
    const p = clamp01((now - m.tween.start) / MOVE_MS);
    const e = easeInOut(p);
    const drawn = new Map<string, SunburstSlot>();
    for (const [id, to] of m.target) {
      // a node new to the chart grows from the start of its slot
      const from = m.tween.from.get(id) ?? { t0: to.t0, t1: to.t0, ring: to.ring };
      drawn.set(id, { t0: lerp(from.t0, to.t0, e), t1: lerp(from.t1, to.t1, e), ring: lerp(from.ring, to.ring, e) });
    }
    m.drawn = drawn;
    m.rings = lerp(m.tween.rings, m.targetRings, e);
    m.core = lerp(m.tween.core, m.targetCore, e);
    if (p >= 1) m.tween = null;
    else moving = true;
  }
  if (m.enterStart !== null) {
    if (now - m.enterStart >= ENTER_MS) m.enterStart = null;
    else moving = true;
  }
  return moving;
}

function hide(g: SVGGElement) {
  if (g.style.display !== 'none') g.style.display = 'none';
}

function paint(m: Motion, geo: SunburstGeometry, done: ReadonlyMap<string, number>, now: number) {
  const { cx, cy, inner, outer, gap, maxBand, edge } = geo;
  const rings = Math.max(1, m.rings);
  const band = Math.min(maxBand, (outer - inner - gap * (rings - 1)) / rings);
  // Entrance timeline: 0 → the outermost ring has swept round and filled.
  const enter = m.enterStart === null ? 1 : clamp01((now - m.enterStart) / ENTER_MS);
  const T = enter * (SWEEP + FILL_LAG + STAGGER * (Math.ceil(rings) - 1));

  for (const { id, g, seg, bar } of m.domNodes) {
    const slot = m.drawn.get(id);
    if (!slot || !seg || slot.ring <= 0.001) {
      hide(g);
      continue;
    }
    const k = slot.ring; // continuous while zooming
    const grow = easeOut(clamp01((T - (k - 1) * STAGGER) / SWEEP));
    const fill = easeOut(clamp01((T - FILL_LAG - (k - 1) * STAGGER) / SWEEP));
    const t0 = slot.t0 * grow;
    const t1 = slot.t1 * grow;
    const base = inner + (k - 1) * (band + gap);
    const r0 = Math.max(0, base);
    const r1 = Math.max(r0, base + band * lerp(0.35, 1, grow));
    const opacity = clamp01(k); // a ring sliding into the centre fades as it goes
    const d = opacity > 0.01 ? pentagonBandPath(cx, cy, t0, t1, r0, r1) : '';
    if (!d) {
      hide(g);
      continue;
    }
    g.style.display = '';
    g.style.opacity = opacity < 1 ? opacity.toFixed(3) : '';
    seg.setAttribute('d', d);
    const share = (done.get(id) ?? 0) * fill;
    bar?.setAttribute('d', share > 0 ? pentagonBandPath(cx, cy, t0, t0 + (t1 - t0) * share, Math.max(r0, r1 - edge), r1) : '');
    // Which way "out" is, for the hover lift (CSS moves it, so it eases).
    const [ux, uy] = pentagonPoint(t1 - t0 >= 1 - 1e-6 ? 0.5 : (t0 + t1) / 2);
    const len = Math.hypot(ux, uy) || 1;
    g.style.setProperty('--px-sun-lx', `${((ux / len) * LIFT).toFixed(2)}px`);
    g.style.setProperty('--px-sun-ly', `${((uy / len) * LIFT).toFixed(2)}px`);
  }

  const coreDone = m.coreDone;
  if (coreDone) {
    const c = easeOut(clamp01(T / (SWEEP + FILL_LAG)));
    coreDone.setAttribute('d', pentagonBandPath(cx, cy, 0, m.core * c, geo.coreR - geo.coreEdge, geo.coreR));
  }
}
