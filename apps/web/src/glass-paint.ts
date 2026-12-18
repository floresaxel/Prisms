/**
 * Painting part of the page onto a 2D canvas, by hand, from its own layout —
 * the picture the WebGL glass refracts (complete-glass.ts: a checked-off row;
 * glass-edges.ts: the ends of a scrolling list).
 *
 * Drawn: backgrounds and outlines (rounded where the element is; a border on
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

/** SVG icons as images, made once each: an icon's markup with its CSS colour and stroke written onto it. */
export class Icons {
  private made = new Map<string, HTMLImageElement | null>();
  private making = new Map<string, Promise<void>>();
  /** Called when an icon that was asked for (and missing) is ready. */
  onReady: (() => void) | null = null;

  private fastKey(svg: SVGSVGElement, w: number, h: number): string | null {
    // Fast path for sprite icons (<svg><use href="#i-..." /></svg>): avoid cloning
    // and XMLSerializer on every cache hit.
    if (svg.childElementCount !== 1) return null;
    const first = svg.firstElementChild;
    if (!first || first.tagName.toLowerCase() !== 'use') return null;
    const ref = first.getAttribute('href') ?? first.getAttribute('xlink:href') ?? '';
    if (!ref) return null;
    const cs = getComputedStyle(svg);
    return `use:${ref}|${Math.round(w * 2)}x${Math.round(h * 2)}|${cs.color}|${cs.stroke}|${cs.fill}|${cs.strokeWidth}`;
  }

  private key(svg: SVGSVGElement, w: number, h: number): { key: string; src: string } {
    const cs = getComputedStyle(svg);
    const copy = svg.cloneNode(true) as SVGSVGElement;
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
    const markup = new XMLSerializer().serializeToString(copy);
    return { key: markup, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}` };
  }

  /** The icon's image if it's made; else starts making it and returns null. */
  get(svg: SVGSVGElement, w: number, h: number): HTMLImageElement | null {
    const fast = this.fastKey(svg, w, h);
    if (fast !== null && this.made.has(fast)) return this.made.get(fast) ?? null;
    if (fast !== null && this.making.has(fast)) return null;
    const { key: markupKey, src } = this.key(svg, w, h);
    const key = fast ?? markupKey;
    if (this.made.has(key)) return this.made.get(key) ?? null;
    if (!this.making.has(key)) {
      const img = new Image();
      img.src = src;
      this.making.set(
        key,
        img.decode().then(
          () => {
            this.made.set(key, img);
            this.making.delete(key);
            this.onReady?.();
          },
          () => {
            this.made.set(key, null);
            this.making.delete(key);
          },
        ),
      );
    }
    return null;
  }

  /** Make every icon under `root` (as it is laid out now), and wait for them. */
  async preload(root: Element): Promise<void> {
    for (const svg of root.querySelectorAll('svg')) {
      const b = svg.getBoundingClientRect();
      if (!(b.width > 0 && b.height > 0)) continue;
      // the laid-out size, as `paintTree` asks for it
      const cs = getComputedStyle(svg);
      this.get(svg, parseFloat(cs.width) || b.width, parseFloat(cs.height) || b.height);
    }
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
}

/**
 * Paint what's inside `root` (not `root`'s own box: the caller fills its
 * backdrop) onto `c`, whose current transform maps css px.
 */
export function paintTree(c: CanvasRenderingContext2D, root: Element, o: PaintOptions): void {
  const { ox, oy } = o;
  const inBands = (b: DOMRect) => !o.bands || o.bands.some((band) => b.bottom >= band.top && b.top <= band.bottom);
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
    if (rects.length === 1) {
      let str = s;
      // ellipsised: cut it where the browser did
      const clip = clipOf(parent);
      if (clip && cs.textOverflow === 'ellipsis' && rects[0]!.right > clip.right + 0.5) {
        const room = clip.right - rects[0]!.left;
        let lo = 0;
        let hi = s.length;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (c.measureText(`${s.slice(0, mid).trimEnd()}…`).width <= room) lo = mid;
          else hi = mid - 1;
        }
        str = `${s.slice(0, lo).trimEnd()}…`;
      }
      withClip(parent, () => at(str, rects[0]!));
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

  const box = (el: Element, cs: CSSStyleDeclaration, b: DOMRect, a: number) => {
    const x = b.left - ox;
    const y = b.top - oy;
    const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, b.width / 2, b.height / 2);
    withClip(el, () => {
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
      c.globalAlpha = 1;
    });
  };

  const walk = (el: Element, alpha: number) => {
    if (el !== root && o.skip && el.matches(o.skip)) return;
    if (el instanceof HTMLCanvasElement) return;
    // outside every band: not even its style is looked at (a long list is mostly this)
    const b = el === root && !o.withRoot ? null : el.getBoundingClientRect();
    if (b && !inBands(b)) return;
    const cs = styleOf(el);
    if (cs.display === 'none') return;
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
          const img = o.icons.get(el, lw, lh);
          if (img) withClip(el, () => { c.globalAlpha = a; c.drawImage(img, b.left - ox, b.top - oy, b.width, b.height); c.globalAlpha = 1; });
          return;
        }
        if (el instanceof HTMLImageElement) {
          if (el.complete && el.naturalWidth) withClip(el, () => { c.globalAlpha = a; c.drawImage(el, b.left - ox, b.top - oy, b.width, b.height); c.globalAlpha = 1; });
          return;
        }
        box(el, cs, b, a);
      }
    }
    for (const child of el.childNodes) {
      if (child instanceof Text) {
        if (shown) text(child, el, cs, a);
      } else if (child instanceof Element) walk(child, a);
    }
  };
  walk(root, 1);
}
