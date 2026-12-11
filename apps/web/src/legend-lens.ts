/**
 * The lens on Tasks' Projects card (By project › List): an invisible glass of a
 * fixed height over the card's rows that shows where the list is, gliding as it
 * scrolls. It is seen only in what it does to the rows: magnified most at its
 * middle (a dome), squeezed hard top to bottom and out of focus where they cross
 * its rims (refraction), the rest giving way a little so the card's first and
 * last rows stay where they are.
 *
 * Where it sits: the scroll's progress picks a point down the window (its top at
 * the start, its bottom at the end, so both ends of the list are reachable), and
 * that point, found in its section, lands as far through the section's card row
 * as it is through the section — continuous as the list scrolls. (The card groups
 * projects by vision, the list may not: then the point moves between rows that
 * aren't neighbours, and the lens glides there.)
 *
 * Pure geometry here (tested); `useLegendLens` drives it from the page.
 */

export interface Span {
  top: number;
  bottom: number;
}

/** A section of the list (page coords) and the card row that stands for it (card coords). */
export interface LensSection {
  list: Span;
  row: Span;
}

/**
 * The point down the window the lens follows: `progress` (0 at the list's top,
 * 1 at its end) of the way from the window's top to its bottom.
 */
export function viewPoint(view: Span, progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return view.top + p * (view.bottom - view.top);
}

/** Where page point `y` falls on the card: as far through its section's row as it is through the section. */
export function cardPoint(y: number, sections: readonly LensSection[]): number | null {
  if (sections.length === 0) return null;
  for (const s of sections) {
    if (y >= s.list.top && y < s.list.bottom) {
      const h = s.list.bottom - s.list.top;
      const f = h > 0 ? (y - s.list.top) / h : 0;
      return s.row.top + f * (s.row.bottom - s.row.top);
    }
  }
  // outside every section: the nearest end of the list
  const first = sections.reduce((a, b) => (b.list.top < a.list.top ? b : a));
  const last = sections.reduce((a, b) => (b.list.bottom > a.list.bottom ? b : a));
  return y < first.list.top ? first.row.top : last.row.bottom;
}

/** The lens: `height` tall, centred on `center`, kept inside `bounds` (the card's rows). */
export function lensAt(center: number, height: number, bounds: Span): Span {
  const span = bounds.bottom - bounds.top;
  if (span <= height) return { top: bounds.top + (span - height) / 2, bottom: bounds.top + (span + height) / 2 };
  const top = Math.min(bounds.bottom - height, Math.max(bounds.top, center - height / 2));
  return { top, bottom: top + height };
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export interface LensOptions {
  /** How much bigger a row at the lens's middle is (0.16 = 16%). */
  gain: number;
  /** How much less the lens magnifies at its rims than at its middle (0.4: the rims at 60%). */
  dome: number;
  /** The shoulder: how far outside the lens the magnification eases off, px. */
  edge: number;
  /** How hard a rim squeezes what crosses it, top to bottom (0.4 = down to 60%, before the magnification). */
  rim: number;
  /** How wide each rim's band of refraction is, px (centred on the rim). */
  rimWidth: number;
}

/** How much the lens magnifies at `y`: a dome inside (1 at its middle), easing to 0 over the shoulder outside. */
export function lensWeight(y: number, lens: Span, o: Pick<LensOptions, 'dome' | 'edge'>): number {
  const half = (lens.bottom - lens.top) / 2;
  const mid = lens.top + half;
  const d = Math.abs(y - mid);
  if (d <= half) {
    const t = half > 0 ? d / half : 0;
    return 1 - o.dome * t * t;
  }
  const rimW = 1 - o.dome;
  return o.edge > 0 ? rimW * (1 - smooth((d - half) / o.edge)) : 0;
}

/** The rims, where light bends hardest: a smooth hump centred on each, `width` wide; 0 elsewhere. */
export function rimWeight(y: number, lens: Span, width: number): number {
  if (width <= 0) return 0;
  const d = Math.min(Math.abs(y - lens.top), Math.abs(y - lens.bottom));
  const t = d / (width / 2);
  if (t >= 1) return 0;
  const c = Math.cos((Math.PI / 2) * t);
  return c * c;
}

/**
 * The fisheye: the card's content [0, height] stretched under the lens, pinched
 * at its rims and squeezed evenly elsewhere, so both ends stay put. Returns a map
 * from where a point is to where it is drawn, its magnification across (`scale`)
 * and how much it is stretched top to bottom (`stretch`, the map's slope).
 */
export function lensField(height: number, lens: Span, o: LensOptions): { at: (y: number) => number; scale: (y: number) => number; stretch: (y: number) => number } {
  const n = Math.max(1, Math.ceil(height));
  const local = (y: number) => o.gain * lensWeight(y, lens, o) - o.rim * rimWeight(y, lens, o.rimWidth);
  // cumulative extra length, 1 px steps (cheap: a card is a few hundred px)
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i]! + local(i + 0.5);
  const total = cum[n]!;
  const squeeze = height > 0 ? total / height : 0;
  const extra = (y: number) => {
    if (y <= 0) return 0;
    if (y >= n) return total;
    const i = Math.floor(y);
    return cum[i]! + (cum[i + 1]! - cum[i]!) * (y - i);
  };
  return {
    at: (y) => y + extra(y) - squeeze * y,
    // across, only the dome magnifies (there's room); top to bottom, the map's own slope
    scale: (y) => 1 + o.gain * lensWeight(y, lens, o),
    stretch: (y) => 1 + local(y) - squeeze,
  };
}

/**
 * One frame of a critically damped spring from `pos` (moving at `vel` px/ms)
 * toward `target`: it glides — a new target bends its path rather than kicking
 * it, as plain easing would on every scroll step. `omega` is its stiffness (/ms).
 */
export function springStep(pos: number, vel: number, target: number, dt: number, omega: number): { pos: number; vel: number } {
  if (omega <= 0) return { pos: target, vel: 0 };
  const x = pos - target;
  const e = Math.exp(-omega * dt);
  const a = vel + omega * x;
  return { pos: target + (x + a * dt) * e, vel: (vel - omega * a * dt) * e };
}

/** One frame of easing `cur` toward `want`, time constant `tau` ms (0 = at once). */
export function easeToward(cur: number, want: number, dt: number, tau: number): number {
  if (tau <= 0) return want;
  return cur + (want - cur) * (1 - Math.exp(-dt / tau));
}

/**
 * Where the lens may go: the card's rows, plus room past the first and last so
 * that over either end row it can sit centred on it and its rim falls outside
 * the row (never across it).
 */
export function lensRange(rows: Span, lensH: number, rim: number, firstH: number, lastH: number): Span {
  return {
    top: rows.top - Math.max(rim / 2, lensH / 2 - firstH / 2),
    bottom: rows.bottom + Math.max(rim / 2, lensH / 2 - lastH / 2),
  };
}

/**
 * A rim's refraction, `t` 0→1 down the rim's band: how far (as a share of the
 * most) what shows there is taken from below — 0 at both sides of the band (no
 * seam), most at the rim. Taken from below on the band's upper half and less so
 * on its lower half, the rows are squeezed going into the rim and stretched
 * coming out of it: a smooth warp, as at a list's ends. (The lower rim is the
 * mirror: taken from above.)
 */
export function rimShift(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  const s = Math.sin(Math.PI * c);
  // squared: it leaves the band's sides flat, so the glass hands back to the rows there unseen
  return s * s;
}

/**
 * How much of a rim's band is glass at all, `t` 0→1 down it: all of it but its
 * outer few px, where it hands back to the rows as they are (the warp is ~0
 * there already). Keeps the band's very edge rows untouched.
 */
export function rimWindow(t: number): number {
  const ease = (a: number, b: number, x: number) => {
    const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };
  return ease(0.07, 0.25, t) * ease(0.93, 0.75, t);
}

/** How much a rim softens, `t` 0→1 down its band: none at its sides, most at the rim. */
export function rimSoftness(t: number): number {
  const s = rimShift(t);
  return s * s;
}