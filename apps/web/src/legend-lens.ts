/**
 * The lens on Tasks' Projects card (By project › List): glass over the card's
 * rows that shows which projects the list is showing now, and follows the
 * scroll. The rows under it are magnified, a fisheye with smooth shoulders, and
 * the rest give way a little so the first and last rows stay where they are.
 *
 * Each row holds the share of itself that its section has on screen: a section
 * half scrolled out lights the half of its row on that side, so the glass slides
 * through the rows continuously as the list scrolls, not row by row. Rows lit
 * side by side merge into one strip. The card groups projects by vision while
 * the list may not, so what the list shows can be more than one run of rows —
 * each run gets its own strip.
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
 * The part of each section's row that is on screen, in the sections' order: as
 * far through the row as the window's ends are through the section. A section
 * wholly off screen is an empty span at the row's edge on that side (above the
 * window: its bottom; below: its top), so it grows in from where the glass comes.
 */
export function rowShares(view: Span, sections: readonly LensSection[]): Span[] {
  return sections.map(({ list, row }) => {
    const h = list.bottom - list.top;
    const rh = row.bottom - row.top;
    if (h <= 0 || list.bottom <= view.top) return { top: row.bottom, bottom: row.bottom };
    if (list.top >= view.bottom) return { top: row.top, bottom: row.top };
    const f0 = Math.max(0, (view.top - list.top) / h);
    const f1 = Math.min(1, (view.bottom - list.top) / h);
    return { top: row.top + f0 * rh, bottom: row.top + f1 * rh };
  });
}

/** The lit shares as strips: empty ones dropped, ones within `gap` px of each other merged. */
export function mergeSpans(spans: readonly Span[], gap: number, minLen = 0.5): Span[] {
  const lit = spans.filter((s) => s.bottom - s.top >= minLen).sort((a, b) => a.top - b.top);
  const out: Span[] = [];
  for (const s of lit) {
    const prev = out[out.length - 1];
    if (prev && s.top - prev.bottom <= gap) prev.bottom = Math.max(prev.bottom, s.bottom);
    else out.push({ ...s });
  }
  return out;
}

/** A strip is never thinner than this (a row's height, about): a window inside one tall section still reads. */
export function withMinHeight(span: Span, min: number, bounds: Span): Span {
  const h = span.bottom - span.top;
  if (h >= min) return span;
  const mid = (span.top + span.bottom) / 2;
  let top = mid - min / 2;
  top = Math.max(bounds.top, Math.min(top, bounds.bottom - min));
  return { top, bottom: top + min };
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** How much the lenses hold `y`: 1 inside one, easing to 0 over `edge` px outside its ends. */
export function lensWeight(y: number, lenses: readonly Span[], edge: number): number {
  let w = 0;
  for (const lens of lenses) {
    if (y >= lens.top && y <= lens.bottom) return 1;
    const d = y < lens.top ? lens.top - y : y - lens.bottom;
    if (edge > 0) w = Math.max(w, 1 - smooth(d / edge));
  }
  return w;
}

/**
 * The rim, where light bends hardest: 0 inside a lens and far from one, rising
 * to 1 and back over the `edge` px just outside each of its ends (a sine hump).
 */
export function rimWeight(y: number, lenses: readonly Span[], edge: number): number {
  let r = 0;
  if (edge <= 0) return 0;
  for (const lens of lenses) {
    if (y >= lens.top && y <= lens.bottom) return 0;
    const d = y < lens.top ? lens.top - y : y - lens.bottom;
    if (d < edge) r = Math.max(r, Math.sin((Math.PI * d) / edge));
  }
  return r;
}

export interface LensOptions {
  /** How much bigger a row fully under the lens is (0.09 = 9%). */
  gain: number;
  /** The shoulder: how far outside the lens the magnification eases off, px. */
  edge: number;
  /** How much the rim squeezes what passes it, top to bottom (0.25 = to 75%). */
  rim?: number;
}

/**
 * The fisheye: the card's content [0, height] stretched where the lenses are,
 * pinched at their rims (refraction: a row crossing one is squeezed top to
 * bottom) and squeezed evenly elsewhere, so both ends stay put. Returns a map
 * from where a point is to where it is drawn, its magnification there (`scale`,
 * across) and how much it is stretched top to bottom (`stretch`: the map's slope).
 */
export function lensField(height: number, lenses: readonly Span[], o: LensOptions): { at: (y: number) => number; scale: (y: number) => number; stretch: (y: number) => number } {
  const n = Math.max(1, Math.ceil(height));
  const rim = o.rim ?? 0;
  const local = (y: number) => o.gain * lensWeight(y, lenses, o.edge) - rim * rimWeight(y, lenses, o.edge);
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
    // across, only the lens magnifies (there's room); top to bottom, the map's own slope
    scale: (y) => 1 + o.gain * lensWeight(y, lenses, o.edge),
    stretch: (y) => 1 + local(y) - squeeze,
  };
}

/** One frame of easing `cur` toward `want`, time constant `tau` ms (0 = at once). */
export function easeToward(cur: number, want: number, dt: number, tau: number): number {
  if (tau <= 0) return want;
  return cur + (want - cur) * (1 - Math.exp(-dt / tau));
}
