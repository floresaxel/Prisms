/**
 * Plan › Roadmap › Flow, without a DOM: the roadmap as the projects that have
 * to happen, in order, for its outcomes — and through them the vision — to come
 * true. Two layouts over ONE roadmap:
 *
 *   Structured  one row per outcome, one column per step (worked out from the
 *               links), every row ending in its outcome and all of them in the
 *               vision.
 *   Free flow   the same projects and links, placed by hand. A group IS an
 *               outcome: dropping a card into one sets what the project delivers.
 *
 * Nothing here needs a new table:
 *   - outcomes live on the roadmap node, `attributes.outcomes`;
 *   - what a project delivers, its "done when" and rough size live on the
 *     project node, `attributes.outcome_id | done_when | size`;
 *   - free-flow spots are `diagram_layouts` rows with the roadmap as the diagram
 *     (and, for an outcome no project delivers yet, its own `x`/`y`);
 *   - links are dependency edges (FS / SS) straight from project to project.
 *
 * Status, steps and "waits on" come from roadmap-model, so they agree with the
 * Order / Mind map / Outline / List views and with Plan › Vision.
 */
import { MAX_MILESTONE_GROW, type DecisionBranch, type MilestoneGrow, type RoadmapDecision, type RoadmapMilestone } from '@prisms/core';

import type { RoadmapDecisionModel, RoadmapLink, RoadmapModel, RoadmapProject } from './roadmap-model';
import { buildOpen, OPEN, rowParent, type FlowRow, type ItemLink, type OpenModel } from './roadmap-open';
import { tr } from './terms';

// --- what lives in attributes ----------------------------------------------------

export type DoorState = 'done' | 'now' | 'ready' | 'wait';
export type ProjectSize = 'S' | 'M' | 'L';
export const PROJECT_SIZES: readonly { value: ProjectSize; label: string }[] = [
  { value: 'S', label: 'Small' },
  { value: 'M', label: 'Medium' },
  { value: 'L', label: 'Large' },
];

export interface FlowOutcome {
  readonly id: string;
  /** Short name: the row / group label. */
  readonly name: string;
  /** What has to be true. */
  readonly statement: string;
  /** How you'll know it is. */
  readonly measure: string;
  /** Free-flow spot of its pentagon, once it has been put somewhere. */
  readonly x?: number;
  readonly y?: number;
  /** Flagged as critical: it, everything that delivers it and all they wait on glow (`criticalPath`). */
  readonly critical?: boolean;
  /**
   * Vision-driven: it comes true once this OTHER vision is achieved (vision-achieved.ts),
   * and any project delivering it is done too. Absent: its projects alone make it true.
   */
  readonly visionId?: string;
}

/** The vision a vision-driven outcome waits on, as the board shows it. */
export interface OutcomeDriver {
  readonly visionId: string;
  readonly title: string;
  readonly achieved: boolean;
}

export interface ProjectExtras {
  readonly outcomeId: string | null;
  readonly doneWhen: string;
  readonly size: ProjectSize | null;
}

type Attrs = Readonly<Record<string, unknown>>;
const MAX_OUTCOMES = 24;
const MAX_TEXT = 2000;

const str = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The roadmap's outcomes, in order. Anything malformed is dropped, never thrown. */
export function readOutcomes(attributes: unknown): FlowOutcome[] {
  const raw = attributes && typeof attributes === 'object' ? (attributes as Attrs)['outcomes'] : undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: FlowOutcome[] = [];
  for (const item of raw.slice(0, MAX_OUTCOMES)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Attrs;
    const id = str(o['id'], 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const x = num(o['x']);
    const y = num(o['y']);
    const visionId = str(o['vision_id'], 64);
    out.push({
      id,
      name: str(o['name'], 80),
      statement: str(o['statement']),
      measure: str(o['measure']),
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
      ...(o['critical'] === true ? { critical: true } : {}),
      ...(visionId ? { visionId } : {}),
    });
  }
  return out;
}

/** The roadmap's attributes with `outcomes` replaced; every other key is kept. */
export function withOutcomes(attributes: Attrs, outcomes: readonly FlowOutcome[]): Record<string, unknown> {
  return {
    ...attributes,
    outcomes: outcomes.map((o) => ({
      id: o.id,
      name: o.name,
      statement: o.statement,
      measure: o.measure,
      ...(o.x !== undefined && o.y !== undefined ? { x: Math.round(o.x), y: Math.round(o.y) } : {}),
      ...(o.critical ? { critical: true } : {}),
      ...(o.visionId ? { vision_id: o.visionId } : {}),
    })),
  };
}

/** Is the project flagged as on the critical path (`attributes.critical`)? */
export const readCritical = (attributes: unknown): boolean =>
  !!attributes && typeof attributes === 'object' && (attributes as Attrs)['critical'] === true;

/** A project's attributes with its critical flag set or cleared; every other key is kept. */
export function withCritical(attributes: Attrs, on: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if (on) next['critical'] = true;
  else delete next['critical'];
  return next;
}

export function readExtras(attributes: unknown): ProjectExtras {
  const a = attributes && typeof attributes === 'object' ? (attributes as Attrs) : {};
  const size = a['size'];
  const outcome = str(a['outcome_id'], 64);
  return {
    outcomeId: outcome || null,
    doneWhen: str(a['done_when']),
    size: size === 'S' || size === 'M' || size === 'L' ? size : null,
  };
}

/** A project's attributes with the given extras changed; every other key is kept. */
export function withExtras(attributes: Attrs, patch: Partial<ProjectExtras>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if ('outcomeId' in patch) {
    if (patch.outcomeId) next['outcome_id'] = patch.outcomeId;
    else delete next['outcome_id'];
  }
  if ('doneWhen' in patch) {
    if (patch.doneWhen) next['done_when'] = patch.doneWhen.slice(0, MAX_TEXT);
    else delete next['done_when'];
  }
  if ('size' in patch) {
    if (patch.size) next['size'] = patch.size;
    else delete next['size'];
  }
  return next;
}

// --- geometry -----------------------------------------------------------------------

/** Structured layout: card, column pitch, rows, outcome caps, the vision bar. */
export const S = { W: 136, H: 76, PITCH: 164, X0: 14, TOP: 40, ROW: 88, CAPW: 128, THW: 28 } as const;
/** Free flow: card, column pitch, row pitch, the vision door. */
export const F = { W: 164, H: 60, COLP: 224, X0: 40, ROW: 76, VW: 120, VY: 24, MIN_VX: 1196 } as const;

/** Free flow: the clear air kept between whatever is being carried and the vision door. */
export const DOOR_GAP = 40;

/** How far right of `vx` the vision door has to stand to keep DOOR_GAP clear of a carried outline ending at `right`. */
export const doorPush = (vx: number, right: number): number => Math.max(0, right + DOOR_GAP - vx);

/** The fastest the room a drag added closes up again (screen px a second), and how it eases out at the end (ms). */
const CLOSE = { SPEED: 1100, EASE: 160 } as const;

/**
 * The board keeps the width a drag gave it. It gives the spare room back only while the drag is
 * held over the left half of the canvas: not at all at the middle, then faster the further left
 * (full speed from a quarter of the way in), slowing down as it reaches `need`.
 *
 * `kept` and `need` are in board units; `at` is where the pointer is across the canvas
 * (0 its left edge, 1 its right), `dt` the ms since the last frame.
 */
export function closeRoom(kept: number, need: number, at: number, dt: number, zoom = 1): number {
  if (kept <= need) return need;
  const t = Math.min(1, Math.max(0, (0.5 - at) / 0.25));
  if (t === 0) return kept;
  const left = (kept - need) * zoom;
  const step = Math.min((CLOSE.SPEED * t * t * (3 - 2 * t) * dt) / 1000, left * (1 - Math.exp(-dt / CLOSE.EASE)));
  return left - step < 0.5 ? need : kept - step / zoom;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Box extends Point {
  readonly w: number;
  readonly h: number;
}

export const snap = (v: number): number => Math.round(v / 8) * 8;

/** A right-pointing arrowhead whose tip sits 1px short of (x, y). */
export const headAt = (x: number, y: number): string => `M ${x - 1} ${y} L ${x - 8} ${y - 4.5} L ${x - 8} ${y + 4.5} Z`;

const r1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * A smooth link from a card's right edge to another's left edge, with its midpoint:
 * one S-curve, its handles half the distance across (the canvas mockup's), or a
 * wide loop when the target is not to the right. Both layouts draw every link with
 * it, so a card gliding from one to the other keeps the same kind of line.
 */
export function curve(sx: number, sy: number, tx: number, ty: number): { d: string; head: string; mx: number; my: number; pts: Cubic } {
  [sx, sy, tx, ty] = [r1(sx), r1(sy), r1(tx), r1(ty)];
  const back = tx < sx + 24;
  const dx = back ? 70 : r1(Math.max(26, (tx - sx) * 0.5));
  const ex = tx - 8;
  return {
    d: `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ty}, ${ex} ${ty}`,
    head: `M ${tx - 1} ${ty} L ${tx - 9} ${ty - 4.5} L ${tx - 9} ${ty + 4.5} Z`,
    mx: 0.125 * sx + 0.375 * (sx + dx) + 0.375 * (ex - dx) + 0.125 * ex,
    my: (sy + ty) / 2,
    pts: [sx, sy, sx + dx, sy, ex - dx, ty, ex, ty],
  };
}

/**
 * A polygon with its corners rounded: each corner cut `r` back along both sides (less on a
 * short side) and joined by a curve through the corner.
 */
export function roundedPolygon(pts: readonly (readonly [number, number])[], r: number): string {
  const n = pts.length;
  let d = '';
  for (let i = 0; i < n; i++) {
    const [x, y] = pts[i]!;
    const [px, py] = pts[(i + n - 1) % n]!;
    const [nx, ny] = pts[(i + 1) % n]!;
    const lp = Math.hypot(px - x, py - y) || 1;
    const ln = Math.hypot(nx - x, ny - y) || 1;
    const rr = Math.min(r, lp / 2, ln / 2);
    d += `${i ? 'L' : 'M'} ${r1(x + ((px - x) * rr) / lp)} ${r1(y + ((py - y) * rr) / lp)} Q ${x} ${y} ${r1(x + ((nx - x) * rr) / ln)} ${r1(y + ((ny - y) * rr) / ln)} `;
  }
  return `${d}Z`;
}

/**
 * An outcome on the Structured board: a pentagon, point up, as the outcome marks are,
 * filling the CAPW × H box (inset half a stroke), corners rounded.
 */
export const CAP_SHAPE = roundedPolygon(
  [
    [S.CAPW / 2, 1],
    [S.CAPW - 1, 26],
    [S.CAPW - 13, S.H - 1],
    [13, S.H - 1],
    [1, 26],
  ],
  9,
);
/** How far in from the box's sides the pentagon's slanted sides are at mid-height, where arrows meet it. */
export const CAP_INSET = 3;

/** A cubic Bézier's start, two handles and end: x0 y0 x1 y1 x2 y2 x3 y3. */
export type Cubic = readonly [number, number, number, number, number, number, number, number];

/** How far apart the chevrons on a project → outcome line ride, and how big each is. */
export const CHEVRON = { GAP: 60, ARM: 5, REACH: 4 } as const;

/**
 * Chevrons riding a curve, each pointing the way it runs: `>` marks every `CHEVRON.GAP`
 * along its length, centred in it, clear of both ends (the arrowhead sits at the far one).
 * One path of open `>` strokes, to draw over the line in the same colour.
 */
export function chevronsAlong(c: Cubic, gap: number = CHEVRON.GAP): string {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = c;
  const at = (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
      y: u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
    };
  };
  // the length along the curve, sampled
  const N = 48;
  const pts = Array.from({ length: N + 1 }, (_, i) => at(i / N));
  const len = [0];
  for (let i = 1; i <= N; i++) len.push(len[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
  const total = len[N]!;
  const clear = 10;
  const n = Math.floor((total - 2 * clear) / gap) + 1;
  if (n < 1) return '';
  const first = (total - (n - 1) * gap) / 2;
  let d = '';
  let i = 1;
  for (let k = 0; k < n; k++) {
    const s = first + k * gap;
    while (i < N && len[i]! < s) i++;
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const f = (s - len[i - 1]!) / (len[i]! - len[i - 1]! || 1);
    const px = a.x + (b.x - a.x) * f;
    const py = a.y + (b.y - a.y) * f;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / l;
    const uy = (b.y - a.y) / l;
    // a short run's handles cross and the curve doubles back on itself: no chevron points back
    if (ux * (x3 - x0) + uy * (y3 - y0) <= 0) continue;
    // tip ahead of the point, the two arms swept back either side of the line
    const tx = px + ux * CHEVRON.REACH;
    const ty = py + uy * CHEVRON.REACH;
    const bx = px - ux * CHEVRON.REACH;
    const by = py - uy * CHEVRON.REACH;
    d += `M ${r1(bx - uy * CHEVRON.ARM)} ${r1(by + ux * CHEVRON.ARM)} L ${r1(tx)} ${r1(ty)} L ${r1(bx + uy * CHEVRON.ARM)} ${r1(by - ux * CHEVRON.ARM)} `;
  }
  return d.trim();
}

/**
 * An outcome in free flow: a rounded pentagon, point up, standing on its own. The projects that
 * deliver it point at its left point; from its right point a line runs on into the vision.
 */
export const O = { W: 124, H: 116, R: 16 } as const;
const OUT_PTS: readonly (readonly [number, number])[] = [
  [O.W / 2, 0],
  [O.W, O.H * 0.4],
  [O.W * 0.81, O.H],
  [O.W * 0.19, O.H],
  [0, O.H * 0.4],
];
export const OUT_SHAPE = roundedPolygon(OUT_PTS, O.R);
/** Where lines meet an outcome's pentagon, from its spot: in at the left point, out at the right. */
export const OUT_IN: Point = { x: 4, y: O.H * 0.4 };
export const OUT_OUT: Point = { x: O.W - 4, y: O.H * 0.4 };
/** Signed distance from (x, y) to the outcome pentagon's edge (negative inside), scaled to a w × h box: its glass bends along it. */
export function outcomeSdf(x: number, y: number, w: number = O.W, h: number = O.H): number {
  const k = Math.min(w / O.W, h / O.H);
  const px = x / k;
  const py = y / k;
  const v = OUT_PTS;
  let d = (px - v[0]![0]) ** 2 + (py - v[0]![1]) ** 2;
  let s = 1;
  for (let i = 0, j = v.length - 1; i < v.length; j = i, i++) {
    const [ix, iy] = v[i]!;
    const [jx, jy] = v[j]!;
    const ex = jx - ix, ey = jy - iy, wx = px - ix, wy = py - iy;
    const t = Math.min(1, Math.max(0, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
    d = Math.min(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2);
    const a = py >= iy, b = py < jy, c = ex * wy > ey * wx;
    if ((a && b && c) || (!a && !b && !c)) s = -s;
  }
  return s * Math.sqrt(d) * k;
}

/**
 * Every outcome's pentagon: where it was put (`given`), else in a column a little right of all
 * the cards, level with the cards that deliver it (stacked below the others when none do),
 * never on top of another.
 */
function outcomeSpots(flow: FlowModel, proj: ReadonlyMap<string, Point>, given: (o: FlowOutcome) => Point | undefined): Map<string, Point> {
  let right: number = F.X0;
  for (const q of proj.values()) right = Math.max(right, q.x + F.W);
  const x = snap(right + 72);
  const out = new Map<string, Point>();
  const taken: Point[] = [];
  for (const o of flow.outcomes) {
    const g = given(o);
    if (!g) continue;
    out.set(o.id, g);
    taken.push(g);
  }
  let next: number = F.VY + 40;
  for (const o of flow.outcomes) {
    if (out.has(o.id)) continue;
    const members = flow.cards.filter((c) => c.outcomeId === o.id && proj.has(c.id)).map((c) => proj.get(c.id)!);
    let y = members.length ? snap(members.reduce((s, q) => s + q.y + F.H / 2, 0) / members.length - O.H / 2) : next;
    y = Math.max(8, y);
    for (let i = 0; i < 40 && taken.some((t) => Math.abs(t.x - x) < O.W + 16 && Math.abs(t.y - y) < O.H + 16); i++) y += O.H + 16;
    const spot = { x, y };
    out.set(o.id, spot);
    taken.push(spot);
    next = Math.max(next, y + O.H + 16);
  }
  return out;
}

/** A milestone's glass box in free flow, around its projects' spots, with room for its flag on top. */
export function msBoxOf(spots: readonly Point[]): Box | null {
  if (spots.length === 0) return null;
  const x0 = Math.min(...spots.map((c) => c.x)) - 20;
  const y0 = Math.min(...spots.map((c) => c.y)) - 44;
  const x1 = Math.max(...spots.map((c) => c.x)) + F.W + 20;
  const y1 = Math.max(...spots.map((c) => c.y)) + F.H + 18;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * A milestone's glass in free flow: round its members' spots (projects and decision diamonds,
 * both F.W × F.H), stretched past them by `grow` where an edge was dragged out.
 */
export function msGlass(spots: readonly Point[], grow?: MilestoneGrow | null): Box | null {
  const b = msBoxOf(spots);
  if (!b || !grow) return b;
  return { x: b.x - grow.l, y: b.y - grow.t, w: b.w + grow.l + grow.r, h: b.h + grow.t + grow.b };
}
/** The side (or corner) of a milestone's glass taken hold of to stretch it. */
export type GlassEdge = 'l' | 'r' | 't' | 'b' | 'tl' | 'tr' | 'bl' | 'br';
/**
 * A milestone's stretch once edge `edge` has been pulled by (`dx`, `dy`) from `base`, on the grid;
 * never pulled in past its members (no side below 0).
 */
export function growBy(base: MilestoneGrow | null | undefined, edge: GlassEdge, dx: number, dy: number): MilestoneGrow {
  const g = base ?? { l: 0, t: 0, r: 0, b: 0 };
  const side = (v: number) => Math.min(MAX_MILESTONE_GROW, Math.max(0, snap(v)));
  return {
    l: edge.includes('l') ? side(g.l - dx) : g.l,
    r: edge.includes('r') ? side(g.r + dx) : g.r,
    t: edge.includes('t') ? side(g.t - dy) : g.t,
    b: edge.includes('b') ? side(g.b + dy) : g.b,
  };
}
/** A free-flow group's box around its cards' spots. */
export function boxOf(spots: readonly Point[]): Box | null {
  if (spots.length === 0) return null;
  const x0 = Math.min(...spots.map((c) => c.x)) - 16;
  const y0 = Math.min(...spots.map((c) => c.y)) - 34;
  const x1 = Math.max(...spots.map((c) => c.x)) + F.W + 16;
  const y1 = Math.max(...spots.map((c) => c.y)) + F.H + 14;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** The box of an outcome nothing delivers yet, from its (virtual) card spot. */
export const emptyBox = (p: Point): Box => ({ x: p.x - 16, y: p.y - 34, w: F.COLP + F.W + 32, h: 34 + F.H + 14 });
/** How much of a free-flow card at `q` lies under box `b`, 0..1 of its area. */
export function coverShare(b: Box, q: Point): number {
  const w = Math.min(b.x + b.w, q.x + F.W) - Math.max(b.x, q.x);
  const h = Math.min(b.y + b.h, q.y + F.H) - Math.max(b.y, q.y);
  return w > 0 && h > 0 ? (w * h) / (F.W * F.H) : 0;
}
/** A group dropped over at least this much of a card takes the card in; any less, it moves aside. */
export const ABSORB_SHARE = 0.5;
/**
 * The shortest shift, on the grid, that leaves a dropped group's `box` clear of everything at
 * `spots` (cards, or what their size says) with `gap` between; never off the board's top or left.
 * A best-first search over the ways out of whatever is in the way, so stepping off one card
 * never lands it on another. Past `budget` candidates (a crowd it can't leave) it keeps the
 * one that overlapped least.
 */
export function clearOf(box: Box, spots: readonly Sized[], gap = 12, budget = 400): Point {
  const away = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0) * Math.ceil(Math.abs(v) / 8) * 8 + 0;
  const hits = (p: Point) => {
    const b = { x: box.x + p.x, y: box.y + p.y };
    return spots.filter((s) => s.x < b.x + box.w + gap && s.x + (s.w ?? F.W) > b.x - gap && s.y < b.y + box.h + gap && s.y + (s.h ?? F.H) > b.y - gap);
  };
  const cost = (p: Point) => Math.abs(p.x) + Math.abs(p.y);
  const open: Point[] = [{ x: 0, y: 0 }];
  const seen = new Set<string>(['0,0']);
  let least = { p: { x: 0, y: 0 }, n: Infinity };
  for (let i = 0; i < budget && open.length; i++) {
    open.sort((u, v) => cost(u) - cost(v));
    const p = open.shift()!;
    const inWay = hits(p);
    if (inWay.length === 0) return p;
    if (inWay.length < least.n) least = { p, n: inWay.length };
    const b = { x: box.x + p.x, y: box.y + p.y };
    for (const q of inWay)
      for (const w of [
        { x: away(q.x - gap - (b.x + box.w)), y: 0 },
        { x: away(q.x + (q.w ?? F.W) + gap - b.x), y: 0 },
        { x: 0, y: away(q.y - gap - (b.y + box.h)) },
        { x: 0, y: away(q.y + (q.h ?? F.H) + gap - b.y) },
      ]) {
        const n = { x: p.x + w.x, y: p.y + w.y };
        const k = `${n.x},${n.y}`;
        if (seen.has(k) || box.x + n.x < 0 || box.y + n.y < 0) continue;
        seen.add(k);
        open.push(n);
      }
  }
  return least.p;
}/** A spot with a size: a card (F.W × F.H) unless it says otherwise (an outcome's pentagon). */
export type Sized = Point & { readonly w?: number; readonly h?: number };
/** Does a free-flow card at `a` touch `b` (a card, or what its size says), with `gap` between? */
const cardsMeet = (a: Point, b: Sized, gap = 8) => a.x < b.x + (b.w ?? F.W) + gap && a.x + F.W + gap > b.x && a.y < b.y + (b.h ?? F.H) + gap && a.y + F.H + gap > b.y;
/**
 * Where a card a group just took in settles: where it lies (on the grid) if that is clear of
 * every card in `taken`, else the free spot nearest it a column or a row from one of the
 * group's cards (`around`); where it lies if there is none.
 */
export function slotNear(want: Point, taken: readonly Sized[], around: readonly Point[]): Point {
  const at = { x: Math.max(8, snap(want.x)), y: Math.max(8, snap(want.y)) };
  const free = (p: Point) => p.x >= 8 && p.y >= 8 && !taken.some((t) => cardsMeet(p, t));
  if (free(at)) return at;
  const steps = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => ({ x: i * F.COLP, y: j * F.ROW }))).filter((s) => s.x || s.y);
  const spots = around.flatMap((a) => steps.map((s) => ({ x: a.x + s.x, y: a.y + s.y }))).filter(free);
  spots.sort((u, v) => Math.hypot(u.x - want.x, u.y - want.y) - Math.hypot(v.x - want.x, v.y - want.y));
  return spots[0] ?? clearNear(at, taken);
}
/** Everything standing on the free-flow board as sized boxes (cards, diamonds, outcome pentagons), those in `except` left out. */
export function boardObstacles(free: Pick<FreeLayout, 'proj' | 'dec' | 'out'>, except: readonly string[] = []): Sized[] {
  const out: Sized[] = [];
  for (const [id, q] of free.proj) if (!except.includes(id)) out.push(q);
  for (const [id, q] of free.dec) if (!except.includes(id)) out.push(q);
  for (const [id, q] of free.out) if (!except.includes(id)) out.push({ ...q, w: O.W, h: O.H });
  return out;
}
/**
 * The free grid spot nearest `want` (board px, on the grid) for something `self` big (a card
 * unless it says otherwise): rings of grid steps outward until one clear of everything in
 * `taken` turns up; `want` itself if none does within `rings`. What is dropped in free flow
 * lands here, so nothing ever settles on top of anything else.
 */
export function clearNear(want: Point, taken: readonly Sized[], self: { w: number; h: number } = { w: F.W, h: F.H }, rings = 24): Point {
  const at = { x: Math.max(8, snap(want.x)), y: Math.max(8, snap(want.y)) };
  const gap = 8;
  const meets = (p: Point, b: Sized) => p.x < b.x + (b.w ?? F.W) + gap && p.x + self.w + gap > b.x && p.y < b.y + (b.h ?? F.H) + gap && p.y + self.h + gap > b.y;
  const free = (p: Point) => p.x >= 8 && p.y >= 8 && !taken.some((t) => meets(p, t));
  if (free(at)) return at;
  const STEP = 16;
  for (let r = 1; r <= rings; r++) {
    let best: Point | null = null;
    let bestD = Infinity;
    for (let i = -r; i <= r; i++)
      for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        const p = { x: at.x + i * STEP * 2, y: at.y + j * STEP };
        if (!free(p)) continue;
        const dd = Math.hypot(p.x - want.x, p.y - want.y);
        if (dd < bestD) {
          best = p;
          bestD = dd;
        }
      }
    if (best) return best;
  }
  return at;
}
export const inBox = (b: Box | null, p: Point, margin = 0): boolean =>
  !!b && p.x >= b.x - margin && p.x <= b.x + b.w + margin && p.y >= b.y - margin && p.y <= b.y + b.h + margin;

/** Does `from` reach `to` along links (from → to)? */
export function reaches(links: readonly Pick<RoadmapLink, 'from' | 'to'>[], from: string, to: string): boolean {
  const adj = new Map<string, string[]>();
  for (const l of links) (adj.get(l.from) ?? adj.set(l.from, []).get(l.from)!).push(l.to);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const n = stack.pop()!;
    if (n === to) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const m of adj.get(n) ?? []) stack.push(m);
  }
  return false;
}

export interface CriticalPath {
  /** Projects flagged critical themselves. */
  readonly flagged: ReadonlySet<string>;
  /** Outcomes flagged critical. */
  readonly outcomes: ReadonlySet<string>;
  /** Every project that glows: the flagged ones, those delivering a flagged outcome, and all they wait on. */
  readonly cards: ReadonlySet<string>;
  /** The links between them (`linkKey`), all the way back. */
  readonly links: ReadonlySet<string>;
}

/**
 * What the critical flags light: from each flagged project, and each project that delivers
 * a flagged outcome, back along every link into it (finish → start or start together), all
 * the way to the left. Only what comes before: nothing after a flagged project glows.
 */
export function criticalPath(
  links: readonly Pick<RoadmapLink, 'from' | 'to'>[],
  projects: readonly { readonly id: string; readonly critical: boolean; readonly outcomeId: string | null }[],
  outcomes: readonly Pick<FlowOutcome, 'id' | 'critical'>[],
): CriticalPath {
  const flaggedOutcomes = new Set(outcomes.filter((o) => o.critical).map((o) => o.id));
  const flagged = new Set(projects.filter((p) => p.critical).map((p) => p.id));
  const cards = new Set(projects.filter((p) => p.critical || (p.outcomeId !== null && flaggedOutcomes.has(p.outcomeId))).map((p) => p.id));
  const into = new Map<string, Pick<RoadmapLink, 'from' | 'to'>[]>();
  for (const l of links) (into.get(l.to) ?? into.set(l.to, []).get(l.to)!).push(l);
  const onPath = new Set<string>();
  const stack = [...cards];
  while (stack.length) {
    const id = stack.pop()!;
    for (const l of into.get(id) ?? []) {
      onPath.add(linkKey(l));
      if (cards.has(l.from)) continue;
      cards.add(l.from);
      stack.push(l.from);
    }
  }
  return { flagged, outcomes: flaggedOutcomes, cards, links: onPath };
}

// --- the flow model -------------------------------------------------------------------

export interface FlowCard {
  readonly id: string;
  readonly title: string;
  readonly project: RoadmapProject;
  readonly state: DoorState;
  readonly pct: number;
  /** 1-based step, or null when nothing links it ("any time"). */
  readonly step: number | null;
  readonly col: number;
  readonly extras: ProjectExtras;
  /** The outcome it delivers, if that outcome still exists. */
  readonly outcomeId: string | null;
  /** Delivers an outcome, or leads (along links) to a project that does. */
  readonly leads: boolean;
  /** Flagged as critical itself (`attributes.critical`). */
  readonly critical: boolean;
  readonly meta: string;
  // structured geometry
  readonly lane: string;
  readonly row: number;
  readonly x: number;
  readonly y: number;
  /** The middle of its header, where links to the project itself meet it. */
  readonly cy: number;
  /** Full height: the header, plus its rows while it is open. */
  readonly h: number;
  /** What it lists while it is open (Structured). */
  readonly rows: readonly FlowRow[];
}

/** A decision on the Structured board: a diamond in a card's slot, in its origin's row. */
export interface FlowDecision {
  readonly id: string;
  readonly model: RoadmapDecisionModel;
  readonly lane: string;
  readonly col: number;
  readonly row: number;
  readonly x: number;
  readonly y: number;
  readonly cy: number;
  readonly h: number;
}

/** A line to or from a decision: an origin into it, it out to a path's first project, or a project pointing back to it. */
export interface DecisionLine {
  readonly key: string;
  readonly kind: 'from' | DecisionBranch | 'back';
  readonly decisionId: string;
  readonly projectId: string;
  readonly d: string;
  readonly head: string;
}

/** Where a decision diamond filling `b` is met: its origin on the left point, the two paths
 *  leaving its upper and lower right sides, and what points back at its foot. */
export function decisionPorts(b: Box): { in: Point; a: Point; b: Point; back: Point } {
  return {
    in: { x: b.x, y: b.y + b.h / 2 },
    a: { x: b.x + (b.w * 3) / 4, y: b.y + b.h / 4 },
    b: { x: b.x + (b.w * 3) / 4, y: b.y + (b.h * 3) / 4 },
    back: { x: b.x + b.w / 2, y: b.y + b.h },
  };
}

/** The diamond's outline in its own w × h box, corners slightly rounded. */
export const diamondPath = (w: number, h: number): string =>
  roundedPolygon(
    [
      [w / 2, 1],
      [w - 1, h / 2],
      [w / 2, h - 1],
      [1, h / 2],
    ],
    6,
  );

/**
 * Every decision's lines, drawn from where things stand (`card` for a project's box,
 * `diamond` for a decision's): each origin into the left point, each path out to the
 * project it starts with (the path not taken has none — it was archived), and each project
 * pointing back, from its foot round to the diamond's.
 */
export function decisionLines(
  decisions: readonly RoadmapDecisionModel[],
  card: (id: string) => Box | undefined,
  diamond: (id: string) => Box | undefined,
): DecisionLine[] {
  const out: DecisionLine[] = [];
  for (const dec of decisions) {
    const box = diamond(dec.id);
    if (!box) continue;
    const port = decisionPorts(box);
    for (const id of dec.fromIds) {
      const c = card(id);
      if (!c) continue;
      const k = curve(c.x + c.w, c.y + c.h / 2, port.in.x, port.in.y);
      out.push({ key: `dec-${dec.id}-from-${id}`, kind: 'from', decisionId: dec.id, projectId: id, d: k.d, head: k.head });
    }
    for (const b of ['a', 'b'] as const) {
      if (dec.chosen && dec.chosen !== b) continue;
      const p = port[b];
      for (const id of dec[b].ids) {
        const c = card(id);
        if (!c) continue;
        const k = curve(p.x, p.y, c.x, c.y + c.h / 2);
        out.push({ key: `dec-${dec.id}-${b}-${id}`, kind: b, decisionId: dec.id, projectId: id, d: k.d, head: k.head });
      }
    }
    for (const id of dec.backIds) {
      const c = card(id);
      if (!c) continue;
      const sx = r1(c.x + c.w / 2);
      const sy = r1(c.y + c.h);
      const tx = r1(port.back.x);
      const ty = r1(port.back.y);
      const low = Math.max(sy, ty) + 44;
      out.push({
        key: `dec-${dec.id}-back-${id}`,
        kind: 'back',
        decisionId: dec.id,
        projectId: id,
        d: `M ${sx} ${sy} C ${sx} ${low}, ${tx} ${low}, ${tx} ${ty + 8}`,
        head: `M ${tx} ${ty + 1} L ${tx - 4.5} ${ty + 8} L ${tx + 4.5} ${ty + 8} Z`,
      });
    }
  }
  return out;
}

export interface FlowLane {
  readonly id: string; // outcome id, or NONE_LANE
  readonly outcome: FlowOutcome | null;
  readonly members: readonly FlowCard[];
  readonly rows: number;
  readonly top: number;
  readonly h: number;
  readonly index: number;
}

export interface FlowCap {
  readonly outcome: FlowOutcome;
  readonly x: number;
  readonly y: number;
  readonly cy: number;
  readonly count: number;
  readonly done: number;
  /** The other vision it waits on (a vision-driven outcome whose vision still exists), else null. */
  readonly driver: OutcomeDriver | null;
  /** True: its driving vision is achieved (if it has one) and every project delivering it is done. */
  readonly met: boolean;
}

/** Is an outcome true: its vision (if it waits on one) achieved, and every project delivering it done — at least one, without a vision. */
export const outcomeMet = (count: number, done: number, driver: OutcomeDriver | null): boolean =>
  driver ? driver.achieved && done === count : count > 0 && done === count;

/** How far an outcome's ring is filled, 0–1: its waiting vision counts as one more thing to deliver it. */
export const capFrac = (c: Pick<FlowCap, 'count' | 'done' | 'driver'>): number =>
  c.driver ? (c.done + (c.driver.achieved ? 1 : 0)) / (c.count + 1) : c.count ? c.done / c.count : 0;

/**
 * Blank: added and left as it came, with no name and nothing else given. A new outcome, milestone
 * or decision is written only once it isn't (and a new project only once it has a title).
 */
export const blankOutcome = (o: Pick<FlowOutcome, 'name' | 'statement' | 'measure' | 'visionId' | 'critical'>): boolean =>
  !o.name.trim() && !o.statement.trim() && !o.measure.trim() && !o.visionId && !o.critical;
export const blankMilestone = (m: Pick<RoadmapMilestone, 'name' | 'projectIds' | 'afterIds' | 'decisionIds'>): boolean =>
  !m.name.trim() && m.projectIds.length === 0 && m.afterIds.length === 0 && (m.decisionIds?.length ?? 0) === 0;
export const blankDecision = (d: Pick<RoadmapDecision, 'question' | 'fromIds' | 'a' | 'b' | 'backIds'>): boolean =>
  !d.question.trim() && !d.a.label.trim() && !d.b.label.trim() && [d.fromIds, d.a.ids, d.b.ids, d.backIds].every((xs) => xs.length === 0);
/** A gap: nothing delivers it — no project, and no vision it waits on. */
export const outcomeGap = (c: Pick<FlowCap, 'count' | 'driver'>): boolean => c.count === 0 && !c.driver;

export interface RoutedLink {
  readonly key: string;
  /** The project link it is drawn for; several routes share one while cards are open. */
  readonly link: RoadmapLink;
  readonly item: ItemLink;
  /** How many dependencies are behind it. */
  readonly n: number;
  readonly d: string;
  readonly head: string;
}

/** A line Structured draws that is not a link: a project into its outcome, or an outcome into the vision. */
export interface FlowDecor {
  readonly key: string;
  readonly d: string;
  readonly head?: string;
  /** A project → outcome line's chevrons (`chevronsAlong`); an outcome → vision arrow has none. */
  readonly chev?: string;
  readonly capId?: string;
  /** The project a project → outcome line leaves from. */
  readonly from?: string;
}

export interface FlowGap {
  readonly key: string;
  readonly kind: 'outcome' | 'project';
  readonly id: string;
  readonly text: string;
}

export interface FlowModel {
  readonly cards: readonly FlowCard[];
  readonly byId: ReadonlyMap<string, FlowCard>;
  readonly outcomes: readonly FlowOutcome[];
  readonly links: readonly RoadmapLink[];
  readonly lanes: readonly FlowLane[];
  readonly caps: readonly FlowCap[];
  /** The decisions, placed (Structured). */
  readonly decisions: readonly FlowDecision[];
  readonly decisionById: ReadonlyMap<string, FlowDecision>;
  /** Their lines in, out and back (Structured). */
  readonly decisionLines: readonly DecisionLine[];
  readonly routed: readonly RoutedLink[];
  /** Project → outcome lines (with chevrons) and outcome → vision arrows. */
  readonly decor: readonly FlowDecor[];
  readonly maxStep: number;
  /** Distance between step columns: S.PITCH, or wider so the roadmap fills the canvas. */
  readonly pitch: number;
  readonly capX: number;
  readonly thX: number;
  readonly thTop: number;
  readonly thH: number;
  readonly boardW: number;
  readonly boardH: number;
  readonly onChain: ReadonlySet<string>;
  readonly chainLinks: ReadonlySet<string>;
  /** What the critical flags light. */
  readonly crit: CriticalPath;
  readonly gaps: readonly FlowGap[];
}

export const NONE_LANE = 'none';
export const linkKey = (l: Pick<RoadmapLink, 'from' | 'to'>): string => `${l.from}>${l.to}`;

const doorOf = (p: RoadmapProject): DoorState =>
  p.state === 'done' ? 'done' : p.state === 'progress' ? 'now' : p.state === 'blocked' ? 'wait' : 'ready';

export function cardMeta(card: Pick<FlowCard, 'state' | 'pct' | 'step' | 'project'>): string {
  if (card.state === 'done') return 'Done';
  if (card.state === 'now') return `${card.pct}%`;
  if (card.state === 'ready') return card.step === null ? 'Any time' : 'Ready';
  const count = card.project.blockedBy.length + card.project.blockedByMilestones.length;
  const decisions = card.project.blockedByDecisions.length;
  if (count === 0 && decisions > 0) return decisions === 1 ? 'Waits on a decision' : `Waits on ${decisions} decisions`;
  return `Waits on ${count + decisions}`;
}

/** A project into its outcome on the Structured board, the outcome's column standing at `capX`. */
function deliverLine(c: Pick<FlowCard, 'id' | 'x' | 'cy'>, cap: Pick<FlowCap, 'outcome' | 'cy'>, capX: number): FlowDecor {
  const k = curve(c.x + S.W, c.cy, capX + CAP_INSET, cap.cy);
  return { key: `lane-${cap.outcome.id}-${c.id}`, d: k.d, head: k.head, chev: chevronsAlong(k.pts), capId: cap.outcome.id, from: c.id };
}

/**
 * Structured's outcomes and vision pinned to the canvas's right edge: the column moved `dx`
 * from where `buildFlow` stood it. Each project's line into its outcome is redrawn to reach it;
 * one whose card is under the column (`dx` < 0 when scrolled left) is left out.
 */
export function pinnedDecor(flow: Pick<FlowModel, 'decor' | 'byId' | 'caps' | 'capX'>, dx: number): readonly FlowDecor[] {
  if (dx === 0) return flow.decor;
  const capX = flow.capX + dx;
  const out: FlowDecor[] = [];
  for (const r of flow.decor) {
    if (!r.from) {
      out.push({ ...r, d: shiftPath(r.d, dx), head: r.head && shiftPath(r.head, dx) });
      continue;
    }
    const c = flow.byId.get(r.from);
    const cap = flow.caps.find((q) => q.outcome.id === r.capId);
    if (!c || !cap || c.x + S.W > capX - PIN_CLEAR) continue;
    out.push(deliverLine(c, cap, capX));
  }
  return out;
}
/** How far left of the pinned outcomes a card has to end for its line into them to show. */
export const PIN_CLEAR = 24;

/** An absolute `M x y L x y …` path moved `dx` to the right. */
function shiftPath(d: string, dx: number): string {
  return d.replace(/([ML]) (-?[\d.]+) /g, (_, cmd: string, x: string) => `${cmd} ${r1(Number(x) + dx)} `);
}

const CLOSED: ReadonlySet<string> = new Set();
/** The space between two cards stacked in a column. */
const GAP = S.ROW - S.H;

/** An open card's rows placed under its header, and the height they give it. */
function openCard(id: string, rows: readonly FlowRow[], t: ReadonlyMap<string, number> | undefined): { rows: readonly FlowRow[]; h: number } {
  if (rows.length === 0) return { rows, h: S.H };
  const own = t?.get(id) ?? 0;
  let y = S.H + (OPEN.PAD / 2) * own;
  const placed = rows.map((r) => {
    const vis = r.depth === 0 ? own : own * (t?.get(rowParent(r)) ?? 0);
    const row = { ...r, vis, y };
    y += OPEN.ROW_H * vis;
    return row;
  });
  return { rows: placed, h: y + (OPEN.PAD / 2) * own };
}

/**
 * @param open what is open (Structured); everything closed without it
 * @param t how open each id is, 0–1; only geometry depends on it
 */
export function buildFlow(
  model: RoadmapModel,
  outcomes: readonly FlowOutcome[],
  open: OpenModel = buildOpen(model, CLOSED, CLOSED, CLOSED),
  t?: ReadonlyMap<string, number>,
  /** The canvas's width at 100%. On a wider canvas the steps spread out (up to twice as far
   *  apart) and the outcomes and the vision move right, so the vision stands at its right edge. */
  minW = 0,
  /** Every vision a vision-driven outcome might wait on, by id (vision-achieved: `visionDrivers`). */
  drivers: ReadonlyMap<string, OutcomeDriver> = new Map(),
): FlowModel {
  const known = new Set(outcomes.map((o) => o.id));
  const projects = model.projects;

  // Who leads to an outcome: everything upstream of a project that delivers one.
  const delivers = new Map(projects.map((p) => [p.node.id, readExtras(p.node.attributes)]));
  const leads = new Set<string>();
  const stack = projects.filter((p) => known.has(delivers.get(p.node.id)!.outcomeId ?? '')).map((p) => p.node.id);
  for (const id of stack) leads.add(id);
  // a decision's origin leads on through it, to each of its paths
  const decPrev = new Map<string, string[]>();
  for (const d of model.decisions) for (const id of [...d.a.ids, ...d.b.ids]) (decPrev.get(id) ?? decPrev.set(id, []).get(id)!).push(...d.fromIds);
  while (stack.length) {
    const id = stack.pop()!;
    for (const a of [...(model.byId.get(id)?.waitsOn ?? []), ...(decPrev.get(id) ?? [])]) {
      if (leads.has(a)) continue;
      leads.add(a);
      stack.push(a);
    }
  }

  const maxStep = Math.max(
    projects.reduce((m, p) => (p.step === null ? m : Math.max(m, p.step + 1)), 0),
    ...model.decisions.map((d) => d.step + 1),
  );
  const nCols = Math.max(3, maxStep);
  const natural = S.X0 + (nCols - 1) * S.PITCH + S.W + 28 + S.CAPW + 18 + S.THW + 14;
  const slack = Math.max(0, minW - natural);
  const pitch = S.PITCH + Math.min(S.PITCH, slack / (nCols - 1));
  const capGap = 28 + slack - (pitch - S.PITCH) * (nCols - 1);

  // Lanes: one per outcome, then the projects that deliver none.
  type Draft = { -readonly [K in keyof FlowCard]: FlowCard[K] };
  const drafts: Draft[] = projects.map((p) => {
    const extras = delivers.get(p.node.id)!;
    const outcomeId = extras.outcomeId && known.has(extras.outcomeId) ? extras.outcomeId : null;
    const step = p.step === null ? null : p.step + 1;
    const state = doorOf(p);
    const card = { id: p.node.id, title: p.node.title, project: p, state, pct: p.pct, step, col: step === null ? 0 : step - 1 };
    return {
      ...card,
      extras,
      outcomeId,
      leads: leads.has(p.node.id),
      critical: readCritical(p.node.attributes),
      meta: cardMeta(card),
      lane: outcomeId ?? NONE_LANE,
      row: 0,
      x: 0,
      y: 0,
      cy: 0,
      ...openCard(card.id, open.rows.get(card.id) ?? [], t),
    };
  });
  const laneDefs: { id: string; outcome: FlowOutcome | null }[] = outcomes.map((o) => ({ id: o.id, outcome: o }));
  if (outcomes.length === 0 || drafts.some((c) => c.outcomeId === null)) laneDefs.push({ id: NONE_LANE, outcome: null });
  // A decision stands in the row of what leads into it (else of its first path), in its own column.
  const draftById = new Map(drafts.map((c) => [c.id, c]));
  type DecDraft = { -readonly [K in keyof FlowDecision]: FlowDecision[K] };
  const decDrafts: DecDraft[] = model.decisions.map((d) => {
    const ref = [...d.fromIds, ...d.a.ids, ...d.b.ids].map((id) => draftById.get(id)).find((c) => c !== undefined);
    return { id: d.id, model: d, lane: ref?.lane ?? laneDefs[0]?.id ?? NONE_LANE, col: d.step, row: 0, x: 0, y: 0, cy: 0, h: S.H };
  });
  let y: number = S.TOP;
  const lanes: FlowLane[] = laneDefs.map((l, index) => {
    const members = drafts.filter((c) => c.lane === l.id);
    const slots: (Draft | DecDraft)[] = [...members, ...decDrafts.filter((d) => d.lane === l.id)];
    const cols = new Map<number, (Draft | DecDraft)[]>();
    for (const c of slots) (cols.get(c.col) ?? cols.set(c.col, []).get(c.col)!).push(c);
    let rows = 1;
    for (const list of cols.values()) {
      list.forEach((c, r) => (c.row = r));
      rows = Math.max(rows, list.length);
    }
    const top = y;
    // Each row of cards is a band as tall as its tallest card, so one that opens
    // pushes everything under it down and nothing sideways.
    const band = Array<number>(rows).fill(S.H);
    for (const c of slots) band[c.row] = Math.max(band[c.row]!, c.h);
    let below = top + 24;
    const bandTop = band.map((bh) => {
      const at = below;
      below += bh + GAP;
      return at;
    });
    for (const c of slots) {
      c.x = S.X0 + c.col * pitch;
      c.y = bandTop[c.row]!;
      c.cy = c.y + S.H / 2;
    }
    const h = below - top;
    y += h;
    return { id: l.id, outcome: l.outcome, members, rows, top, h, index };
  });
  const cards: FlowCard[] = drafts;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const boardH = Math.max(y + 12, 320);
  const capX = S.X0 + (nCols - 1) * pitch + S.W + capGap;
  const thX = capX + S.CAPW + 18;
  const boardW = thX + S.THW + 14;

  // Longest chain: walk back from the last step along the links that set each step.
  const onChain = new Set<string>();
  const chainLinks = new Set<string>();
  if (maxStep > 1) {
    const queue = cards.filter((c) => c.step === maxStep);
    for (const c of queue) onChain.add(c.id);
    while (queue.length) {
      const c = queue.pop()!;
      for (const l of model.links) {
        if (l.to !== c.id) continue;
        const q = byId.get(l.from);
        if (!q || q.step === null || c.step === null) continue;
        if ((l.kind === 'FS' && q.step === c.step - 1) || (l.kind === 'SS' && q.step === c.step)) {
          chainLinks.add(linkKey(l));
          if (!onChain.has(q.id)) {
            onChain.add(q.id);
            queue.push(q);
          }
        }
      }
    }
  }

  // Smooth routing, as the canvas draws it: every link is one S-curve from the
  // source's right edge to the target's left edge (`curve`), passing behind any card
  // between. A "start together" link within one column brackets round the left side
  // instead, so it never loops back across the card it leaves.
  /** Where a link meets a card: its header, or the row (or "+N more") of the thing it is about. */
  const anchorY = (c: FlowCard, anchor: string) => {
    const row = anchor === c.id ? undefined : c.rows.find((r) => r.id === anchor);
    return row ? c.y + row.y + (OPEN.ROW_H * row.vis) / 2 : c.cy;
  };
  const routed: RoutedLink[] = open.itemLinks.flatMap((l) => {
    const s = byId.get(l.fromProject);
    const to = byId.get(l.toProject);
    if (!l.project || !s || !to) return [];
    const sy = anchorY(s, l.from);
    const ty = anchorY(to, l.to);
    const tx = to.x;
    let d: string;
    if (to.col <= s.col) {
      const bx = Math.min(s.x, tx) - 34;
      d = `M ${s.x} ${sy} C ${bx} ${sy}, ${bx} ${ty}, ${tx - 8} ${ty}`;
    } else d = curve(s.x + S.W, sy, tx, ty).d;
    return [{ key: l.key, link: l.project, item: l, n: l.edges.length, d, head: headAt(tx, ty) }];
  });

  const caps: FlowCap[] = lanes
    .filter((l) => l.outcome)
    .map((l) => {
      const count = l.members.length;
      const done = l.members.filter((c) => c.state === 'done').length;
      const driver = (l.outcome!.visionId && drivers.get(l.outcome!.visionId)) || null;
      return { outcome: l.outcome!, x: capX, y: l.top + 24, cy: l.top + 24 + S.H / 2, count, done, driver, met: outcomeMet(count, done, driver) };
    });
  const decor: FlowDecor[] = [];
  for (const cap of caps) {
    const lane = lanes.find((l) => l.id === cap.outcome.id)!;
    // every project the row ends on (nothing in the row comes after it) runs into
    // its outcome: one light continuous curve each, chevrons riding it, an arrowhead at the outcome
    for (const c of lane.members) {
      if (model.links.some((l) => l.from === c.id && byId.get(l.to)?.lane === lane.id)) continue;
      // (nor one that leads on into a decision in its row)
      if (decDrafts.some((d) => d.lane === lane.id && d.model.fromIds.includes(c.id))) continue;
      decor.push(deliverLine(c, cap, capX));
    }
    decor.push({
      key: `cap-${cap.outcome.id}`,
      d: `M ${capX + S.CAPW - CAP_INSET} ${cap.cy} L ${thX - 7} ${cap.cy}`,
      head: headAt(thX, cap.cy),
      capId: cap.outcome.id,
    });
  }
  const outcomeLanes = lanes.filter((l) => l.outcome);
  const thTop = outcomeLanes.length ? outcomeLanes[0]!.top + 24 : S.TOP + 24;
  const thBottom = outcomeLanes.length ? outcomeLanes[outcomeLanes.length - 1]!.top + 24 + S.H : thTop + 200;

  // Gaps between the roadmap and its vision — only once it HAS outcomes; before
  // that there is one invitation to add them, not a warning on every project.
  const gaps: FlowGap[] = [];
  if (outcomes.length > 0) {
    for (const cap of caps)
      if (outcomeGap(cap))
        gaps.push({ key: `o:${cap.outcome.id}`, kind: 'outcome', id: cap.outcome.id, text: `“${cap.outcome.statement || cap.outcome.name}” has nothing delivering it` });
    for (const c of cards)
      if (c.outcomeId === null) gaps.push({ key: `p:${c.id}`, kind: 'project', id: c.id, text: `“${c.title}${tr('” doesn’t deliver an outcome')}` });
  }

  const decisions: FlowDecision[] = decDrafts;
  const decisionById = new Map(decisions.map((d) => [d.id, d]));
  const cardBox = (id: string): Box | undefined => {
    const c = byId.get(id);
    return c && { x: c.x, y: c.y, w: S.W, h: S.H };
  };
  const decBox = (id: string): Box | undefined => {
    const d = decisionById.get(id);
    return d && { x: d.x, y: d.y, w: S.W, h: S.H };
  };

  return {
    cards,
    byId,
    outcomes,
    links: model.links,
    lanes,
    caps,
    decisions,
    decisionById,
    decisionLines: decisionLines(model.decisions, cardBox, decBox),
    routed,
    decor,
    maxStep,
    pitch,
    capX,
    thX,
    thTop,
    thH: Math.max(thBottom - thTop, 120),
    boardW,
    boardH,
    onChain,
    chainLinks,
    crit: criticalPath(model.links, cards, outcomes),
    gaps,
  };
}

// --- free flow ------------------------------------------------------------------------------

/** How far each outcome's band sits lower than Structured's, per band above it: room for its group's header. */
export const BAND_DROP = 34;

/**
 * Free flow lined up on Structured's own spots: each card where Structured puts it (its
 * columns a little further apart when Structured's are too close for a free card), and each
 * outcome's band BAND_DROP lower than the one above, so its group's header has room. Switching
 * layouts then moves a card only a little.
 */
export function tidyPositions(flow: FlowModel): { proj: Map<string, Point>; out: Map<string, Point>; dec: Map<string, Point> } {
  const proj = new Map<string, Point>();
  const dec = new Map<string, Point>();
  const pitch = Math.max(flow.pitch, F.W + 36);
  flow.lanes.forEach((l, li) => {
    for (const c of l.members) proj.set(c.id, { x: S.X0 + 10 + c.col * pitch, y: c.y + li * BAND_DROP });
    for (const d of flow.decisions) if (d.lane === l.id) dec.set(d.id, { x: S.X0 + 10 + d.col * pitch, y: d.y + li * BAND_DROP });
  });
  return { proj, out: outcomeSpots(flow, proj, () => undefined), dec };
}

/** A small, steady offset for each card (-2…2 steps): set down by hand rather than on a grid, as the mockup has it. */
function jit(id: string, n: number): number {
  let x = 0;
  for (const ch of id) x = (x * 31 + ch.charCodeAt(0)) % 997;
  return (x % n) - (n - 1) / 2;
}
/** Where a card nobody has moved sits in free flow: its tidy spot, nudged by its own small offset. */
const loosely = (id: string, p: Point): Point => ({ x: Math.round(p.x + jit(id, 5) * 8), y: Math.round(p.y - 6 + jit(`${id}y`, 5) * 5) });

export interface FreeLayout {
  /** Every card's spot: where it was dropped, else near its Structured spot (clear of dropped ones). */
  readonly proj: ReadonlyMap<string, Point>;
  /** Every outcome's pentagon spot. */
  readonly out: ReadonlyMap<string, Point>;
  /** Every decision's spot: where it was dropped, else near its Structured spot. */
  readonly dec: ReadonlyMap<string, Point>;
  /** The Structured arrangement, for "Tidy up". */
  readonly tidy: { proj: ReadonlyMap<string, Point>; out: ReadonlyMap<string, Point>; dec: ReadonlyMap<string, Point> };
  /** True when nothing has been placed by hand yet. */
  readonly pristine: boolean;
}

export function freeLayout(flow: FlowModel, saved: ReadonlyMap<string, Point>): FreeLayout {
  const tidy = tidyPositions(flow);
  const pristine = !flow.cards.some((c) => saved.has(c.id));
  const proj = new Map<string, Point>();
  if (pristine) for (const [k, v] of tidy.proj) proj.set(k, loosely(k, v));
  else {
    const placed: Point[] = [];
    for (const c of flow.cards) {
      const s = saved.get(c.id);
      if (!s) continue;
      proj.set(c.id, s);
      placed.push(s);
    }
    for (const c of flow.cards) {
      if (proj.has(c.id)) continue;
      const t = loosely(c.id, tidy.proj.get(c.id) ?? { x: F.X0, y: F.VY + 34 });
      let yy = t.y;
      for (let i = 0; i < 14 && placed.some((q) => Math.abs(q.x - t.x) < F.W + 8 && Math.abs(q.y - yy) < F.H + 8); i++) yy += F.ROW;
      const spot = { x: t.x, y: yy };
      proj.set(c.id, spot);
      placed.push(spot);
    }
  }
  let bottom = 0;
  for (const p of proj.values()) bottom = Math.max(bottom, p.y + F.H);
  const out = outcomeSpots(flow, proj, (o) => (o.x !== undefined && o.y !== undefined ? { x: o.x, y: o.y } : pristine ? tidy.out.get(o.id) : undefined));
  const dec = new Map<string, Point>();
  for (const d of flow.decisions) {
    const own = d.model.decision;
    if (own.x !== undefined && own.y !== undefined) dec.set(d.id, { x: own.x, y: own.y });
    else dec.set(d.id, loosely(d.id, tidy.dec.get(d.id) ?? { x: F.X0, y: bottom + 40 }));
  }
  return { proj, out, dec, tidy, pristine };
}

/** A free spot for a card that delivers `outcomeId`: under the cards that already do (or left of its pentagon). */
export function spotIn(flow: FlowModel, free: FreeLayout, outcomeId: string | null, exceptId: string | null): Point {
  const others = [...free.proj].filter(([k]) => k !== exceptId).map(([, v]) => v);
  const members = flow.cards.filter((c) => c.outcomeId === outcomeId && c.id !== exceptId && free.proj.has(c.id)).map((c) => free.proj.get(c.id)!);
  let x: number, y: number;
  if (outcomeId && members.length) {
    x = Math.min(...members.map((q) => q.x));
    y = Math.max(...members.map((q) => q.y)) + F.ROW;
  } else if (outcomeId && free.out.has(outcomeId)) {
    const o = free.out.get(outcomeId)!;
    x = Math.max(F.X0, o.x - F.COLP);
    y = o.y + (O.H - F.H) / 2;
  } else {
    x = F.X0;
    y = Math.max(F.VY, ...others.map((q) => q.y + F.H)) + 40;
  }
  for (let i = 0; i < 14 && others.some((q) => Math.abs(q.x - x) < F.W + 8 && Math.abs(q.y - y) < F.H + 8); i++) x += F.COLP;
  return { x, y };
}

// --- the remembered layout --------------------------------------------------------------------

export type FlowLayout = 'structured' | 'free';
export const FLOW_LAYOUT_KEY = 'prisms.roadmap.flowLayout';
export function readFlowLayout(): FlowLayout {
  try {
    return localStorage.getItem(FLOW_LAYOUT_KEY) === 'free' ? 'free' : 'structured';
  } catch {
    return 'structured';
  }
}
export function writeFlowLayout(layout: FlowLayout): void {
  try {
    localStorage.setItem(FLOW_LAYOUT_KEY, layout);
  } catch {
    /* best-effort */
  }
}

export const FLOW_ZOOM_KEY = 'prisms.roadmap.flowZoom';
export function readFlowZoom(clamp: (z: number) => number = (z) => z): number {
  try {
    const raw = localStorage.getItem(FLOW_ZOOM_KEY);
    if (raw === null) return 1;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? clamp(n) : 1;
  } catch {
    return 1;
  }
}
export function writeFlowZoom(zoom: number): void {
  try {
    localStorage.setItem(FLOW_ZOOM_KEY, String(zoom));
  } catch {
    /* best-effort */
  }
}
