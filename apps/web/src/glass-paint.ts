/**
 * Painting part of the page onto a 2D canvas, by hand, from its own layout —
 * the picture the WebGL glass refracts (complete-glass.ts: a checked-off row;
 * glass-edges.ts: the ends of a scrolling list).
 *
 * Drawn: backgrounds, linear-gradient ones included, and outlines (rounded where the element is; a border on
 * some sides only is drawn side by side), text where the browser laid it out
 * (clipped where an ancestor clips it, ellipsised where it is, a wrapped line
 * word by word), SVG icons and images. Not drawn: form fields' values, canvases.
 * Close enough that the glass can start with no effect and hand over to the
 * real page without a visible jump.
 *
 * SVG icons have to be turned into images first, which takes a moment: `Icons`
 * keeps the ones already made, and `preload` waits for the ones a subtree needs.
 */

type Rgba = [number, number, number, number];

/** A map that keeps what was used last: past `cap` entries the longest unused goes. */
export class Recent<K, V> {
  private readonly map = new Map<K, V>();
  constructor(private readonly cap: number) {}
  get size(): number {
    return this.map.size;
  }
  has(k: K): boolean {
    return this.map.has(k);
  }
  get(k: K): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined || this.map.has(k)) {
      this.map.delete(k);
      this.map.set(k, v as V);
    }
    return v;
  }
  set(k: K, v: V): void {
    this.map.delete(k);
    this.map.set(k, v);
    if (this.map.size > this.cap) this.map.delete(this.map.keys().next().value as K);
  }
}

/** How far outside its box an element's outline may reach and still be painted. */
const OUTLINE_SLACK = 4;

/** Colours in another notation, as the browser itself draws them (see `parseColor`). */
const COLOR_CACHE = new Map<string, Rgba | null>();
const COLOR_CACHE_CAP = 256;
let probe: CanvasRenderingContext2D | null | undefined;

/**
 * A computed colour as [r, g, b, a] (0–255, alpha 0–1), or null if it isn't one.
 *
 * Not only `rgb()`: a `color-mix()` computes to `color(srgb r g b / a)` (the
 * Agenda's today column is one), and a theme may use `oklch()`. Read as "not a
 * colour" those were treated as invisible, and the glass ends left them out of the
 * picture: the today tint stopped dead where the glass began. Anything that is
 * not plain rgb is drawn onto a one-pixel canvas and read back.
 */
export function parseColor(c: string): Rgba | null {
  if (!c || c === 'none') return null;
  const hit = COLOR_CACHE.get(c);
  if (hit !== undefined) return hit;
  const m = c.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
    const res: Rgba = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
    if (COLOR_CACHE.size >= COLOR_CACHE_CAP) COLOR_CACHE.clear();
    COLOR_CACHE.set(c, res);
    return res;
  }
  if (probe === undefined) {
    const cv = typeof document === 'undefined' ? null : document.createElement('canvas');
    if (cv) cv.width = cv.height = 1;
    probe = cv?.getContext('2d', { willReadFrequently: true }) ?? null;
  }
  let out: Rgba | null = null;
  if (probe) {
    // a string the canvas doesn't take leaves fillStyle as it was: start from a sentinel to tell
    probe.fillStyle = '#010203';
    probe.fillStyle = c;
    if (probe.fillStyle !== '#010203') {
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      // 8 bits a channel, so a faint tint comes back a touch rounded — close enough
      // to say whether it shows and how dark it is; the painter itself fills with the
      // original string
      const d = probe.getImageData(0, 0, 1, 1).data;
      out = [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    }
  }
  if (COLOR_CACHE.size >= COLOR_CACHE_CAP) COLOR_CACHE.clear();
  COLOR_CACHE.set(c, out);
  return out;
}

const FONT_METRICS = new Map<string, { asc: number; desc: number }>();
if (typeof document !== 'undefined') document.fonts?.addEventListener?.('loadingdone', () => FONT_METRICS.clear());

export const visible = (c: string) => (parseColor(c)?.[3] ?? 0) > 0;

/** A hard inset shadow: a solid band inside an edge (offset `x` / `y`, no blur, no spread). */
export interface InsetBand {
  color: string;
  x: number;
  y: number;
}

/**
 * The hard inset shadows in a computed `box-shadow` — the kind that draws a
 * solid band inside an edge, as the Agenda's task cards are edged in their
 * vision's colour (`inset 3px 0 0 <colour>`). Soft or spread ones are left out:
 * the painter has no blur, and they are decoration a softened edge loses anyway.
 */
export function insetBands(shadow: string): InsetBand[] {
  if (!shadow || shadow === 'none' || !shadow.includes('inset')) return [];
  // split on the commas between shadows, not those inside rgb(…)
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < shadow.length; i++) {
    const ch = shadow[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(shadow.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(shadow.slice(from));
  const out: InsetBand[] = [];
  for (const raw of parts) {
    const p = raw.trim();
    if (!/\binset\b/.test(p)) continue;
    const color = p.match(/(rgba?\([^)]*\)|#[0-9a-f]{3,8}\b)/i)?.[1];
    const lens = (p.replace(/rgba?\([^)]*\)/gi, '').match(/-?[\d.]+px/g) ?? []).map((v) => parseFloat(v));
    const [x = 0, y = 0, blur = 0, spread = 0] = lens;
    if (!color || !visible(color) || blur !== 0 || spread !== 0 || (x === 0 && y === 0)) continue;
    out.push({ color, x, y });
  }
  return out;
}

/** A computed `linear-gradient(…)` / `repeating-linear-gradient(…)`, read for painting. */
export interface LinearGradient {
  repeating: boolean;
  /** CSS angle in degrees: 0 points up, 90 right. */
  angle: number;
  /** Each stop's colour and where it sits, in px when `px` is set, else as a share (0–1) of the gradient line; null = spread evenly. */
  stops: { color: string; at: number | null; px: boolean }[];
}

/** Split on the commas at the top level of `s` (not those inside rgb(…)). */
function topLevelParts(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(s.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(s.slice(from));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const SIDE_ANGLE: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270, 'top right': 45, 'right top': 45, 'bottom right': 135, 'right bottom': 135, 'bottom left': 225, 'left bottom': 225, 'top left': 315, 'left top': 315 };

/** Gradients already read, by the text they were read from. */
const GRADIENTS = new Recent<string, readonly LinearGradient[]>(128);
/** One tile of a repeating gradient, drawn: the same few come up on every repaint. */
const GRADIENT_TILES = new Recent<string, HTMLCanvasElement>(32);

/**
 * The linear gradients in a computed `background-image` (the first layer
 * listed is the topmost) — the Agenda's blocked-time stripes are one. Radial
 * and conic ones, and anything not read, are left out.
 */
export function linearGradients(image: string): readonly LinearGradient[] {
  if (!image || image === 'none' || !image.includes('linear-gradient')) return [];
  const known = GRADIENTS.get(image);
  if (known) return known;
  const out: LinearGradient[] = [];
  for (const layer of topLevelParts(image)) {
    const m = layer.match(/^(repeating-)?linear-gradient\((.*)\)$/s);
    if (!m) continue;
    const args = topLevelParts(m[2]!);
    let angle = 180;
    const first = args[0] ?? '';
    const deg = first.match(/^(-?[\d.]+)(deg|turn|rad|grad)$/);
    if (deg) {
      const v = parseFloat(deg[1]!);
      angle = deg[2] === 'turn' ? v * 360 : deg[2] === 'rad' ? (v * 180) / Math.PI : deg[2] === 'grad' ? v * 0.9 : v;
      args.shift();
    } else if (first.startsWith('to ')) {
      const a = SIDE_ANGLE[first.slice(3).trim()];
      if (a === undefined) continue;
      angle = a;
      args.shift();
    }
    const stops: LinearGradient['stops'] = [];
    for (const arg of args) {
      // a colour then up to two positions ("red 10px 20px" is two stops)
      const cm = arg.match(/^((?:[a-z-]+\([^)]*\))|#[0-9a-f]{3,8}|[a-z]+)\s*(.*)$/i);
      if (!cm) continue;
      const color = cm[1]!;
      const pos = cm[2]!.trim().split(/\s+/).filter(Boolean);
      if (pos.length === 0) stops.push({ color, at: null, px: false });
      for (const p of pos.slice(0, 2)) {
        if (p.endsWith('%')) stops.push({ color, at: parseFloat(p) / 100, px: false });
        else if (p.endsWith('px')) stops.push({ color, at: parseFloat(p), px: true });
        else stops.push({ color, at: null, px: false });
      }
    }
    if (stops.length >= 2) out.push({ repeating: !!m[1], angle, stops });
  }
  GRADIENTS.set(image, out);
  return out;
}

/**
 * Fill the box (x, y, w, h) with gradient `g` as the browser lays it out over
 * a tile of `tw` × `th` that starts at (tx, ty) and repeats: the gradient line
 * runs through the tile's centre at the gradient's angle, as long as the tile
 * is across at that angle. The caller clips to where it shows.
 */
export function fillLinearGradient(c: CanvasRenderingContext2D, g: LinearGradient, x: number, y: number, w: number, h: number, tx: number, ty: number, tw: number, th: number): void {
  if (!(tw > 0 && th > 0 && w > 0 && h > 0)) return;
  const rad = (g.angle * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const len = Math.abs(tw * dx) + Math.abs(th * dy);
  if (!(len > 0)) return;
  // every stop as px along the line, positions filled in and never going back (as CSS does)
  const n = g.stops.length;
  const pos: (number | null)[] = g.stops.map((s) => (s.at === null ? null : s.px ? s.at : s.at * len));
  if (pos[0] === null) pos[0] = 0;
  if (pos[n - 1] === null) pos[n - 1] = g.repeating ? Math.max(0, ...pos.filter((p): p is number => p !== null)) : len;
  for (let i = 1; i < n; i++) {
    if (pos[i] !== null) {
      pos[i] = Math.max(pos[i]!, pos[i - 1]!);
      continue;
    }
    let j = i;
    while (pos[j] === null) j++;
    const from = pos[i - 1]!;
    const to = Math.max(from, pos[j]!);
    for (let k = i; k < j; k++) pos[k] = from + ((to - from) * (k - i + 1)) / (j - i + 1);
  }
  const at = pos as number[];
  // a repeating one: its stops copied along the whole line, back to before it starts
  let stops = g.stops.map((s, i) => ({ color: s.color, at: at[i]! }));
  if (g.repeating) {
    const p0 = at[0]!;
    const period = at[n - 1]! - p0;
    if (!(period > 0.5)) return;
    const reps: { color: string; at: number }[] = [];
    for (let k = Math.floor(-p0 / period) - 1; p0 + k * period <= len + period; k++) {
      for (const s of stops) reps.push({ color: s.color, at: s.at + k * period });
    }
    stops = reps;
  }
  const lo = Math.min(0, stops[0]!.at);
  const hi = Math.max(len, stops[stops.length - 1]!.at);
  const span = hi - lo;
  if (!(span > 0)) return;
  // drawn once on one tile's own canvas, then repeated over the box
  const draw = (cx: CanvasRenderingContext2D, ox0: number, oy0: number) => {
    const sx = ox0 + tw / 2 - (dx * len) / 2;
    const sy = oy0 + th / 2 - (dy * len) / 2;
    const lg = cx.createLinearGradient(sx + dx * lo, sy + dy * lo, sx + dx * hi, sy + dy * hi);
    for (const s of stops) {
      try {
        lg.addColorStop(Math.min(1, Math.max(0, (s.at - lo) / span)), s.color);
      } catch {
        return false; // a colour the canvas won't take
      }
    }
    cx.fillStyle = lg;
    return true;
  };
  const tiles = tw >= w && th >= h && tx <= x && ty <= y;
  if (tiles) {
    if (draw(c, tx, ty)) c.fillRect(x, y, w, h);
    return;
  }
  const dpr = Math.max(1, c.getTransform().a);
  const key = `${JSON.stringify(g)}|${tw}|${th}|${dpr}`;
  let tile = GRADIENT_TILES.get(key);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = Math.max(1, Math.round(tw * dpr));
    tile.height = Math.max(1, Math.round(th * dpr));
    const t = tile.getContext('2d');
    if (!t) return;
    t.setTransform(tile.width / tw, 0, 0, tile.height / th, 0, 0);
    if (!draw(t, 0, 0)) return;
    t.fillRect(0, 0, tw, th);
    GRADIENT_TILES.set(key, tile);
  }
  const pat = c.createPattern(tile, 'repeat');
  if (!pat) return;
  pat.setTransform(new DOMMatrix([tw / tile.width, 0, 0, th / tile.height, tx, ty]));
  c.fillStyle = pat;
  c.fillRect(x, y, w, h);
}

/** A computed `background-size` read against a box of `w` × `h`: the tile's size (the whole box for `auto`). */
function tileSize(size: string, w: number, h: number): [number, number] {
  const first = topLevelParts(size)[0] ?? 'auto';
  if (first === 'cover' || first === 'contain') return [w, h];
  const [a = 'auto', b = 'auto'] = first.split(/\s+/);
  const read = (v: string, whole: number) => (v.endsWith('%') ? (parseFloat(v) / 100) * whole : v.endsWith('px') ? parseFloat(v) : NaN);
  const tw = read(a, w);
  const th = read(b, h);
  return [Number.isFinite(tw) ? tw : w, Number.isFinite(th) ? th : Number.isFinite(tw) ? tw : h];
}

/** The colour `el` actually sits on: its own background, else the nearest one behind it. */
export function backdrop(el: Element): string {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor;
    if (visible(bg)) return bg;
  }
  return 'rgb(255, 255, 255)';
}

/** A dark backdrop (the glass lights its rim differently on one). */
export function isDark(color: string): boolean {
  const c = parseColor(color);
  if (!c) return false;
  return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 < 0.45;
}

/** Attributes that say nothing about how an icon is drawn on its own (no stylesheet reaches it there): kept out of its markup, or the same mark under two test ids would be two images. */
const INERT_ATTR = /^(?:class|role|focusable|tabindex|data-.*|aria-.*)$/;

/** SVG icons as images, made once each: an icon's markup with its CSS colour and stroke written onto it. */
export class Icons {
  /** (bounded: the markup holds the computed colour, so one caught mid-fade is an image of its own) */
  private made = new Recent<string, HTMLImageElement | null>(600);
  private making = new Map<string, Promise<void>>();
  /** What an icon's own markup, size and colours come to as a key: working it out clones the icon. */
  private keys = new Recent<string, string>(600);
  /** Called when an icon that was asked for (and missing) is ready. */
  onReady: (() => void) | null = null;

  private fastKey(svg: SVGSVGElement, w: number, h: number, cs: CSSStyleDeclaration): string | null {
    // Fast path for sprite icons (<svg><use href="#i-..." /></svg>): avoid cloning
    // and XMLSerializer on every cache hit.
    if (svg.childElementCount !== 1) return null;
    const first = svg.firstElementChild;
    if (!first || first.tagName.toLowerCase() !== 'use') return null;
    const ref = first.getAttribute('href') ?? first.getAttribute('xlink:href') ?? '';
    if (!ref) return null;
    return `use:${ref}|${Math.round(w * 2)}x${Math.round(h * 2)}|${cs.color}|${cs.stroke}|${cs.fill}|${cs.strokeWidth}`;
  }

  /** An icon that stands on its own (nothing taken from the sprite): all its picture depends on, as text. */
  private ownKey(svg: SVGSVGElement, w: number, h: number, cs: CSSStyleDeclaration): string | null {
    const html = svg.outerHTML;
    if (html.includes('<use')) return null;
    return `${html}|${w}|${h}|${cs.color}|${cs.stroke}|${cs.fill}|${cs.strokeWidth}`;
  }

  private key(svg: SVGSVGElement, w: number, h: number, cs: CSSStyleDeclaration): string {
    const copy = svg.cloneNode(true) as SVGSVGElement;
    // (an id is drawn by only where something in the icon points at it)
    const ids = /url\(|href="#/.test(copy.innerHTML);
    for (const el of [copy, ...copy.querySelectorAll('*')]) {
      for (const a of [...el.attributes]) if (INERT_ATTR.test(a.name) || (a.name === 'id' && !ids)) el.removeAttributeNode(a);
    }
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', String(w));
    copy.setAttribute('height', String(h));
    copy.setAttribute('color', cs.color);
    copy.setAttribute('style', `color:${cs.color};stroke:${cs.stroke};fill:${cs.fill};stroke-width:${cs.strokeWidth}`);
    // the app's icons are <use href="#i-…"> into the page's sprite (IconSprite), which an image on
    // its own can't reach: put each symbol's drawing in its place
    for (const use of copy.querySelectorAll('use')) {
      const ref = use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '';
      const target = ref.startsWith('#') ? document.getElementById(ref.slice(1)) : null;
      if (!target) continue;
      const inner = document.createElementNS('http://www.w3.org/2000/svg', target.tagName === 'symbol' ? 'svg' : 'g');
      if (target.tagName === 'symbol') {
        for (const a of ['viewBox', 'preserveAspectRatio']) {
          const v = target.getAttribute(a);
          if (v) inner.setAttribute(a, v);
        }
        for (const a of ['x', 'y', 'width', 'height']) {
          const v = use.getAttribute(a);
          if (v) inner.setAttribute(a, v);
        }
        if (!use.getAttribute('width')) inner.setAttribute('width', '100%');
        if (!use.getAttribute('height')) inner.setAttribute('height', '100%');
        for (const child of target.childNodes) inner.appendChild(child.cloneNode(true));
      } else inner.appendChild(target.cloneNode(true));
      use.replaceWith(inner);
    }
    return new XMLSerializer().serializeToString(copy);
  }

  /**
   * The icon's image if it's made; else starts making it and returns null.
   * `onMissing` hears that it is on its way (not that it can't be made at all).
   */
  get(svg: SVGSVGElement, w: number, h: number, onMissing?: () => void): HTMLImageElement | null {
    const cs = getComputedStyle(svg);
    const fast = this.fastKey(svg, w, h, cs);
    const own = fast === null ? this.ownKey(svg, w, h, cs) : null;
    let key = fast ?? (own === null ? undefined : this.keys.get(own));
    let markup: string | null = null;
    if (key === undefined) {
      key = markup = this.key(svg, w, h, cs);
      if (own !== null) this.keys.set(own, key);
    }
    if (this.made.has(key)) return this.made.get(key) ?? null;
    onMissing?.();
    if (!this.making.has(key)) {
      const img = new Image();
      // (a sprite icon's key is not its markup; an icon of its own whose image was dropped has only its key left, which is)
      const src = markup ?? (fast === null ? key : this.key(svg, w, h, cs));
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}`;
      const k = key;
      this.making.set(
        k,
        img.decode().then(
          () => {
            this.made.set(k, img);
            this.making.delete(k);
            this.onReady?.();
          },
          () => {
            this.made.set(k, null);
            this.making.delete(k);
          },
        ),
      );
    }
    return null;
  }

  /** Start making every icon under `root` (as it is laid out now). */
  start(root: Element): void {
    for (const svg of root.querySelectorAll('svg')) {
      const b = svg.getBoundingClientRect();
      if (!(b.width > 0 && b.height > 0)) continue;
      // the laid-out size, as `paintTree` asks for it
      const cs = getComputedStyle(svg);
      this.get(svg, parseFloat(cs.width) || b.width, parseFloat(cs.height) || b.height);
    }
  }

  /** Make every icon under `root`, and wait for them. */
  async preload(root: Element): Promise<void> {
    this.start(root);
    await Promise.all(this.making.values());
  }
}

export interface PaintOptions {
  /** Where the canvas's (0, 0) is, in client px. */
  ox: number;
  oy: number;
  icons: Icons;
  /** Elements (and what's in them) left out of the picture. */
  skip?: string;
  /** false: oot's own opacity is left out (the caller applies it). */
  rootOpacity?: boolean;
  /** Only what overlaps one of these vertical bands (client px) is painted; everything if not given. */
  bands?: { top: number; bottom: number }[];
  /**
   * Paint `root`'s own box as well (background, borders, hard inset shadows):
   * a list row cached on its own, drawn whole — a card with its outline and
   * coloured edge, or a row with the rule under it.
   */
  withRoot?: boolean;
  /** Called when an icon could not be drawn yet, its image still being made (`Icons.onReady` follows). */
  onMissing?: () => void;
}

/**
 * Paint what's inside `root` (not `root`'s own box: the caller fills its
 * backdrop) onto `c`, whose current transform maps css px.
 */
export function paintTree(c: CanvasRenderingContext2D, root: Element, o: PaintOptions): void {
  const { ox, oy } = o;
  // a few px of slack: an outline is drawn outside the box, so a block just past a
  // band still reaches into it with its ring
  const inBands = (b: DOMRect) => !o.bands || o.bands.some((band) => b.bottom + OUTLINE_SLACK >= band.top && b.top - OUTLINE_SLACK <= band.bottom);
  const sharedRange = document.createRange();

  // Cache getComputedStyle per element for this paint pass (shared by walk and clipOf).
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (el: Element): CSSStyleDeclaration => {
    let cs = styles.get(el);
    if (!cs) {
      cs = getComputedStyle(el);
      styles.set(el, cs);
    }
    return cs;
  };

  // what clips an element: the overlap of every ancestor (below `root`) that hides its overflow
  const clips = new Map<Element, DOMRect | null>();
  const clipOf = (el: Element): DOMRect | null => {
    if (el === root || !el.parentElement) return null;
    if (clips.has(el)) return clips.get(el)!;
    const outer = clipOf(el.parentElement);
    const cs = styleOf(el);
    let r = outer;
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
      let b = el.getBoundingClientRect();
      // `overflow: clip` may let things overhang by a margin (the Agenda's now mark
      // sits half outside today's column): clip where the browser does, not flush
      const m = cs.overflowX === 'clip' || cs.overflowY === 'clip' ? parseFloat(cs.getPropertyValue('overflow-clip-margin')) || 0 : 0;
      if (m > 0) b = new DOMRect(b.left - m, b.top - m, b.width + 2 * m, b.height + 2 * m);
      r = outer
        ? new DOMRect(Math.max(b.left, outer.left), Math.max(b.top, outer.top), Math.min(b.right, outer.right) - Math.max(b.left, outer.left), Math.min(b.bottom, outer.bottom) - Math.max(b.top, outer.top))
        : b;
    }
    clips.set(el, r);
    return r;
  };
  const withClip = (el: Element, draw: () => void) => {
    const r = clipOf(el);
    c.save();
    if (r) {
      c.beginPath();
      c.rect(r.left - ox, r.top - oy, r.width, r.height);
      c.clip();
    }
    draw();
    c.restore();
  };

  const text = (node: Text, parent: Element, cs: CSSStyleDeclaration, alpha: number) => {
    const s = node.data;
    if (!s.trim()) return;
    const fontKey = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    c.font = fontKey;
    if ('letterSpacing' in c) (c as unknown as { letterSpacing: string }).letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
    c.fillStyle = cs.color;
    c.globalAlpha = alpha;
    c.textBaseline = 'alphabetic';
    let fm = FONT_METRICS.get(fontKey);
    if (!fm) {
      const m = c.measureText('Hg');
      fm = { asc: m.fontBoundingBoxAscent, desc: m.fontBoundingBoxDescent };
      FONT_METRICS.set(fontKey, fm);
    }
    const { asc, desc } = fm;
    sharedRange.selectNodeContents(node);
    const rects = [...sharedRange.getClientRects()].filter((r) => r.width > 0);
    const at = (str: string, r: DOMRect) => c.fillText(str, r.left - ox, r.top - oy + (r.height - (asc + desc)) / 2 + asc);
    // Text cut with an ellipsis comes back from Chromium as two boxes at the same
    // spot: the whole line as if it were not cut, then the part shown before the "…".
    // Taken for a wrapped line, it was drawn whole and chopped off with no "…".
    const [full, shown] = rects;
    const cut = rects.length === 2 && Math.abs(full!.top - shown!.top) < 1 && Math.abs(full!.left - shown!.left) < 0.5 && shown!.width < full!.width;
    if (rects.length === 1 || cut) {
      // the longest start of the text that passes `fits`, and its "…"
      const ellipsised = (fits: (start: string) => boolean) => {
        let lo = 0;
        let hi = s.length;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (fits(s.slice(0, mid))) lo = mid;
          else hi = mid - 1;
        }
        return `${s.slice(0, lo)}…`;
      };
      let str = s;
      const clip = clipOf(parent);
      if (cut) {
        // cut it where the browser did
        str = ellipsised((start) => c.measureText(start).width <= shown!.width + 0.5);
      } else if (clip && cs.textOverflow === 'ellipsis' && full!.right > clip.right + 0.5) {
        // a browser that gives the whole line only: cut it where the "…" still fits
        const room = clip.right - full!.left;
        str = ellipsised((start) => c.measureText(`${start}…`).width <= room);
      }
      withClip(parent, () => at(str, full!));
    } else if (rects.length > 1) {
      // wrapped: each word where it landed
      withClip(parent, () => {
        let i = 0;
        for (const word of s.split(/(\s+)/)) {
          if (word.trim()) {
            sharedRange.setStart(node, i);
            sharedRange.setEnd(node, i + word.length);
            const r = sharedRange.getClientRects()[0];
            if (r) at(word, r);
          }
          i += word.length;
        }
      });
    }
    c.globalAlpha = 1;
  };

  /** `cs`'s linear-gradient layers over the box (x, y, w, h) rounded by `r`, tiled from the area (px, py, pw, ph). */
  const gradients = (cs: CSSStyleDeclaration, x: number, y: number, w: number, h: number, r: number, px: number, py: number, pw: number, ph: number) => {
    const layers = linearGradients(cs.backgroundImage);
    if (layers.length === 0 || !(w > 0 && h > 0)) return;
    const [tw, th] = tileSize(cs.backgroundSize, pw, ph);
    c.save();
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.clip();
    // the first layer listed is on top: drawn last
    for (let i = layers.length - 1; i >= 0; i--) fillLinearGradient(c, layers[i]!, x, y, w, h, px, py, tw, th);
    c.restore();
  };

  /**
   * An element's `::before`, for one that asks for it (`--px-glass-before: paint`):
   * a positioned layer with a gradient background (the Agenda's drifting stripes
   * where a dragged task does not fit), drawn where its offsets and transform put it.
   */
  const before = (el: Element, b: DOMRect, a: number) => {
    const ps = getComputedStyle(el, '::before');
    if (ps.display === 'none' || ps.content === 'none' || ps.content === 'normal') return;
    if (ps.position !== 'absolute' || linearGradients(ps.backgroundImage).length === 0) return;
    const es = styleOf(el);
    // offsets are from the inside of el's border
    const bl = parseFloat(es.borderLeftWidth) || 0;
    const bt = parseFloat(es.borderTopWidth) || 0;
    const iw = b.width - bl - (parseFloat(es.borderRightWidth) || 0);
    const ih = b.height - bt - (parseFloat(es.borderBottomWidth) || 0);
    const off = (v: string) => (v.endsWith('px') ? parseFloat(v) : NaN);
    const left = off(ps.left);
    const right = off(ps.right);
    const top = off(ps.top);
    const bottom = off(ps.bottom);
    const pw = Number.isFinite(left) && Number.isFinite(right) ? iw - left - right : parseFloat(ps.width);
    const ph = Number.isFinite(top) && Number.isFinite(bottom) ? ih - top - bottom : parseFloat(ps.height);
    if (!(pw > 0 && ph > 0)) return;
    let px = b.left - ox + bl + (Number.isFinite(left) ? left : iw - right - pw);
    let py = b.top - oy + bt + (Number.isFinite(top) ? top : ih - bottom - ph);
    // a running translate (the drift) moves it: read where it is this frame
    if (ps.transform && ps.transform !== 'none') {
      const m = new DOMMatrixReadOnly(ps.transform);
      px += m.e;
      py += m.f;
    }
    withClip(el, () => {
      c.globalAlpha = a * (parseFloat(ps.opacity) || 0);
      const r = Math.min(parseFloat(ps.borderTopLeftRadius) || 0, pw / 2, ph / 2);
      gradients(ps, px, py, pw, ph, r, px, py, pw, ph);
      c.globalAlpha = 1;
    });
  };

  const box = (el: Element, cs: CSSStyleDeclaration, b: DOMRect, a: number) => {
    const x = b.left - ox;
    const y = b.top - oy;
    const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, b.width / 2, b.height / 2);
    // clipped where its parent clips it, not by its own `overflow`: that clips what is
    // inside it, and would cut away its outline, which is drawn outside it
    withClip(el === root || !el.parentElement ? el : el.parentElement, () => {
      c.globalAlpha = a;
      if (visible(cs.backgroundColor)) {
        c.fillStyle = cs.backgroundColor;
        c.beginPath();
        c.roundRect(x, y, b.width, b.height, r);
        c.fill();
      }
      const w = {
        top: cs.borderTopStyle === 'none' ? 0 : parseFloat(cs.borderTopWidth) || 0,
        right: cs.borderRightStyle === 'none' ? 0 : parseFloat(cs.borderRightWidth) || 0,
        bottom: cs.borderBottomStyle === 'none' ? 0 : parseFloat(cs.borderBottomWidth) || 0,
        left: cs.borderLeftStyle === 'none' ? 0 : parseFloat(cs.borderLeftWidth) || 0,
      };
      // gradient backgrounds (a blocked-off block's stripes), over the whole box
      // inside its rounding, tiled from the inside of its border as the browser does
      gradients(cs, x, y, b.width, b.height, r, x + w.left, y + w.top, b.width - w.left - w.right, b.height - w.top - w.bottom);
      // hard inset shadows (a card's coloured edge), as the browser draws them:
      // the inside of the border, less that same rounded shape moved by the
      // offset — so the band wraps round the corners as a thin crescent rather
      // than stopping where the rounding cuts it
      const bands = insetBands(cs.boxShadow);
      if (bands.length > 0) {
        const px = x + w.left;
        const py = y + w.top;
        const pw = b.width - w.left - w.right;
        const ph = b.height - w.top - w.bottom;
        if (pw > 0 && ph > 0) {
          const ri = Math.max(0, r - Math.max(w.left, w.top));
          c.save();
          c.beginPath();
          c.roundRect(px, py, pw, ph, ri);
          c.clip();
          for (const s of bands) {
            c.fillStyle = s.color;
            c.beginPath();
            c.roundRect(px, py, pw, ph, ri);
            c.roundRect(px + s.x, py + s.y, pw, ph, ri);
            c.fill('evenodd');
          }
          c.restore();
        }
      }
      if (w.top > 0 && w.top === w.right && w.top === w.bottom && w.top === w.left) {
        // one outline all round, rounded as the element is
        if (visible(cs.borderTopColor)) {
          c.strokeStyle = cs.borderTopColor;
          c.lineWidth = w.top;
          c.beginPath();
          c.roundRect(x + w.top / 2, y + w.top / 2, b.width - w.top, b.height - w.top, Math.max(0, r - w.top / 2));
          c.stroke();
        }
      } else {
        // some sides only (a row's line under it), or sides of different widths
        // (an Agenda block's colour bar): each side as it is, inside the
        // element's rounding so a rounded box keeps its corners
        const side = (width: number, color: string, rx: number, ry: number, rw: number, rh: number) => {
          if (width > 0 && visible(color)) {
            c.fillStyle = color;
            c.fillRect(rx, ry, rw, rh);
          }
        };
        if (r > 0) {
          c.save();
          c.beginPath();
          c.roundRect(x, y, b.width, b.height, r);
          c.clip();
        }
        side(w.top, cs.borderTopColor, x, y, b.width, w.top);
        side(w.bottom, cs.borderBottomColor, x, y + b.height - w.bottom, b.width, w.bottom);
        side(w.left, cs.borderLeftColor, x, y, w.left, b.height);
        side(w.right, cs.borderRightColor, x + b.width - w.right, y, w.right, b.height);
        if (r > 0) c.restore();
      }
      // an outline (the Agenda's selected block): outside the border, offset as set,
      // rounded as the browser rounds it (the element's radius grown by the gap)
      const ow = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0;
      if (ow > 0 && visible(cs.outlineColor)) {
        const off = parseFloat(cs.outlineOffset) || 0;
        const grow = off + ow / 2;
        c.strokeStyle = cs.outlineColor;
        c.lineWidth = ow;
        c.beginPath();
        c.roundRect(x - grow, y - grow, b.width + 2 * grow, b.height + 2 * grow, r > 0 ? Math.max(0, r + grow) : 0);
        c.stroke();
      }
      c.globalAlpha = 1;
    });
  };

  // `raised`: where an element lifted over its siblings by a z-index (the Agenda's
  // now line, over the blocks written after it) is put, for its parent to paint last
  const walk = (el: Element, alpha: number, raised?: { el: Element; z: number }[]) => {
    if (el !== root && o.skip && el.matches(o.skip)) return;
    if (el instanceof HTMLCanvasElement) return;
    // outside every band: not even its style is looked at (a long list is mostly this)
    const b = el === root && !o.withRoot ? null : el.getBoundingClientRect();
    if (b && !inBands(b)) return;
    const cs = styleOf(el);
    if (cs.display === 'none') return;
    const z = raised && cs.position !== 'static' ? parseInt(cs.zIndex, 10) : 0;
    if (raised && z > 0) {
      raised.push({ el, z });
      return;
    }
    const op = el === root && o.rootOpacity === false ? 1 : parseFloat(cs.opacity);
    const a = alpha * (Number.isNaN(op) ? 1 : op);
    if (a <= 0) return;
    const shown = cs.visibility !== 'hidden';
    if (b) {
      if (shown && b.width > 0 && b.height > 0) {
        if (el instanceof SVGSVGElement) {
          // made at its LAID-OUT size and drawn into the box it has now: an icon
          // scaled by a running animation (the now mark's pulse) has a new box every
          // frame, and keying the image on that asked for a fresh one each repaint
          // — never ready in time, so the icon was never drawn
          const lw = parseFloat(cs.width) || b.width;
          const lh = parseFloat(cs.height) || b.height;
          const img = o.icons.get(el, lw, lh, o.onMissing);
          if (img) withClip(el, () => { c.globalAlpha = a; c.drawImage(img, b.left - ox, b.top - oy, b.width, b.height); c.globalAlpha = 1; });
          return;
        }
        if (el instanceof HTMLImageElement) {
          if (el.complete && el.naturalWidth) withClip(el, () => { c.globalAlpha = a; c.drawImage(el, b.left - ox, b.top - oy, b.width, b.height); c.globalAlpha = 1; });
          return;
        }
        box(el, cs, b, a);
        if (cs.getPropertyValue('--px-glass-before').trim() === 'paint') before(el, b, a);
      }
    }
    const over: { el: Element; z: number }[] = [];
    for (const child of el.childNodes) {
      if (child instanceof Text) {
        if (shown) text(child, el, cs, a);
      } else if (child instanceof Element) walk(child, a, over);
    }
    // lowest first; those at the same height stay in document order (the sort is stable)
    over.sort((p, q) => p.z - q.z);
    for (const r of over) walk(r.el, a);
  };
  walk(root, 1);
}
