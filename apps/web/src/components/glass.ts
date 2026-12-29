import { Recent } from '../glass-paint';
import { refractionMap, shapeRefractionMap } from '../glass-refract';
import { measuredNextFrame, measuredSoon, watchSize, type Measured } from '../shared-observers';

/**
 * Chromium draws an SVG filter as a backdrop-filter (the bend
 * at a pane's rim); other engines get the plain softening in theme.css.
 */
export const svgBackdrop = (): boolean => {
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands;
  return !!brands?.some((b) => /Chromium/i.test(b.brand)) && typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'url(#x)');
};

/** How wide the rim's bend is (px), and the most it shifts what is behind (px, green; red a little more, blue a little less). */
const BEVEL = 11;
const SHIFT = 5;
const SPREAD = 0.06;

const SVG_NS = 'http://www.w3.org/2000/svg';
let seq = 0;

type Sdf = (x: number, y: number, w: number, h: number) => number;

/** Maps already made, as data URLs: panes of one size and shape (every outcome's pentagon) share theirs. */
const maps = new Recent<string, string>(48);
const shapes = new WeakMap<Sdf, number>();
let shapeSeq = 0;
const shapeId = (sdf: Sdf): number => {
  let n = shapes.get(sdf);
  if (n === undefined) shapes.set(sdf, (n = ++shapeSeq));
  return n;
};
/** Every map is drawn on this one canvas. It is written and read back, never shown: kept off the GPU. */
let scratch: CanvasRenderingContext2D | null | undefined;

/** The map for a w × h pane rounded by r (or of another shape), or null where there is no canvas. */
function mapUrl(w: number, h: number, r: number, sdf: Sdf | undefined): string | null {
  // a big pane (a milestone) gets its map at half size, stretched back by feImage: the bend is smooth
  const k = w * h > 90_000 ? 0.5 : 1;
  const mw = Math.max(1, Math.round(w * k));
  const mh = Math.max(1, Math.round(h * k));
  const key = `${sdf ? shapeId(sdf) : 'rect'}|${mw}x${mh}|${w}x${h}|${r * k}|${BEVEL * k}`;
  const had = maps.get(key);
  if (had !== undefined) return had;
  if (scratch === undefined) scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!scratch) return null;
  scratch.canvas.width = mw;
  scratch.canvas.height = mh;
  const pixels = sdf ? shapeRefractionMap(mw, mh, (x, y) => sdf(x / k, y / k, w, h) * k, BEVEL * k) : refractionMap(mw, mh, r * k, BEVEL * k);
  scratch.putImageData(new ImageData(pixels, mw, mh), 0, 0);
  const url = scratch.canvas.toDataURL();
  maps.set(key, url);
  return url;
}

/**
 * Clear glass for an element wearing theme.css's `.px-glass`, as a React ref
 * (`ref={glassRef}`; React 19 runs what it returns on unmount). Where the
 * engine draws an SVG filter as a backdrop (Chromium), what is behind bends
 * round the element's rounded rim (glass-refract.ts) with the colours parting a
 * little, and is a touch more vivid through it; elsewhere `.px-glass`'s faint
 * blur stands in. The map follows the element's size (a new message, an island
 * opening), rebuilt at most once a frame. Panes that mount together are measured
 * together, before the first of them is given its filter.
 */
export function glassRef(el: HTMLElement | null): (() => void) | undefined {
  return attachGlass(el);
}

/**
 * Glass for an element of another shape (clipped to it in CSS): `sdf(x, y, w, h)` is the signed
 * distance to its edge in a w × h box, negative inside (roadmap-flow `outcomeSdf`).
 */
export const glassShapeRef =
  (sdf: Sdf) =>
  (el: HTMLElement | null): (() => void) | undefined =>
    attachGlass(el, sdf);

function attachGlass(el: HTMLElement | null, sdf?: Sdf): (() => void) | undefined {
  if (!el || !svgBackdrop()) return undefined;
  const id = `px-glass-${++seq}`;
  const host = document.createElementNS(SVG_NS, 'svg');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  const f = document.createElementNS(SVG_NS, 'filter');
  f.id = id;
  for (const [k, v] of Object.entries({ filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB', x: '0', y: '0' })) f.setAttribute(k, v);
  const add = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    f.appendChild(n);
    return n;
  };
  const map = add('feImage', { x: '0', y: '0', preserveAspectRatio: 'none', result: 'map' });
  (['r', 'g', 'b'] as const).forEach((c, i) => {
    add('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: (2 * SHIFT * (1 + SPREAD * (1 - i))).toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: `d${c}` });
  });
  add('feColorMatrix', { in: 'dr', type: 'matrix', values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cr' });
  add('feColorMatrix', { in: 'dg', type: 'matrix', values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cg' });
  add('feColorMatrix', { in: 'db', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'cb' });
  add('feComposite', { in: 'cr', in2: 'cg', operator: 'arithmetic', k2: '1', k3: '1', result: 'rg' });
  add('feComposite', { in: 'rg', in2: 'cb', operator: 'arithmetic', k2: '1', k3: '1', result: 'bent' });
  // clear, with a little more colour, as through real glass
  add('feColorMatrix', { in: 'bent', type: 'saturate', values: '1.35' });
  host.appendChild(f);
  document.body.appendChild(host);

  let size = '';
  const build: Measured = () => {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const key = `${w}x${h}x${r}`;
    if (!w || !h || key === size) return null;
    return () => {
      const url = mapUrl(w, h, r, sdf);
      size = key;
      if (url === null) return;
      map.setAttribute('href', url);
      for (const n of [f, map]) {
        n.setAttribute('width', String(w));
        n.setAttribute('height', String(h));
      }
      el.style.setProperty('backdrop-filter', `url(#${id})`);
    };
  };
  const cancelFirst = measuredSoon(build);
  let cancel = () => {};
  const stop = watchSize(el, () => {
    cancel = measuredNextFrame(build);
  });
  return () => {
    cancelFirst();
    cancel();
    stop();
    host.remove();
    el.style.removeProperty('backdrop-filter');
  };
}