/**
 * Glass at the ends of a scrolling list (ScrollRows.tsx), in place of the CSS
 * fade and blur strips: over the end with more behind it, the rows are
 * magnified toward the card's edge, refract a little harder in the last few px,
 * soften and give way to the card, and a thin line of light runs along the edge.
 * Inward, over the strip's inner side, the glass hands over to the list itself
 * with no seam. Each end eases in as it is left and out as it is reached, as the
 * CSS one did.
 *
 * It is drawn live in WebGL from a picture of the rows, painted by hand from
 * their own layout (glass-paint.ts) — so the picture has to be of the rows
 * exactly where they are in the frame it shows in. A list the browser scrolls
 * itself is moved on the compositor, ahead of anything drawn on the main thread,
 * and the two copies of a row step over each other. So in glass mode the list
 * scrolls itself: its overflow is hidden (still a scroll container, but not one
 * the browser scrolls for the user), and wheel and touch move it here, setting
 * `scrollTop` in the same frame the glass is drawn from it. The wheel eases to
 * where it sent the list; a finger drags it, then a flick coasts and slows; it
 * stops dead at either end, and a wheel at an end scrolls the page on. A scroll
 * from anywhere else (a row focused into view, a row removed, a test) is followed
 * at once, in the same frame.
 *
 * All scrolling lists share ONE offscreen WebGL context + compiled shader
 * program (each card owns only a lightweight 2D canvas onto which its end
 * strips are blitted), eliminating per-list WebGL context creation and shader
 * compilation stalls on tab switches and avoiding Chrome's active-context cap.
 *
 * The amounts and length follow the same rules as useScrollFade (which still
 * sets its custom properties on the card: the tests and anything else reading
 * them see no difference). While a field inside the list is being typed in, the
 * picture couldn't show what's typed: the list goes back to the CSS fade and
 * native scrolling until it's left.
 *
 * No WebGL, or a context the browser refuses or loses, is the CSS fade.
 */
import { webglAvailable } from './complete-glass';
import { backdrop, Icons, isDark, paintTree, parseColor } from './glass-paint';
import { scrollPageFrom, sendList, wheelDeltaPx } from './scroll-handoff';
import { measured, measuredNextFrame, watchSize, watchView, watchWindow, type Measured } from './shared-observers';

/** How long an end's glass takes to ease in or out (as the CSS transition). */
export const EDGE_EASE_MS = 240;
/** The longest the glass reaches in from an end, and the most of the list's height it may take (as useScrollFade). */
const MAX_LEN = 72;
const MAX_SHARE = 0.3;
/** The picture reaches past the list so the blur at the edge has something to take in. */
const PAD = 24;
/** How far past an end's strip its picture reaches inward (the lens samples a little further in). */
const REACH = 10;
/** A finger has to move this far before it is scrolling rather than tapping. */
const SLOP = 6;

/**
 * What useScrollFade tells the list (it does not bubble): it now has more than it can
 * show, or no longer has. `by`: its rows changed, or only its size (or a row's) did.
 */
export const OVERFLOW_EVENT = 'px-overflow';
export interface Overflow {
  overflows: boolean;
  by: 'rows' | 'size';
}

export const GLASS_CLASS = 'px-rows--glass';
export const LITE_CLASS = 'px-rows--lite';
/** Sent to a list by what has just moved its rows by hand in this frame: the glass is redrawn now, not a frame later. */
export const GLASS_NOW = 'px-glass-now';

// ─── adaptive low-resource detection ─────────────────────────────────────────

let reducedMotionQuery: MediaQueryList | null | undefined;
let reducedMotionCached = false;
function reducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (reducedMotionQuery === undefined) {
    reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionCached = reducedMotionQuery.matches;
    reducedMotionQuery.addEventListener?.('change', (e) => {
      reducedMotionCached = e.matches;
    });
  }
  return reducedMotionCached;
}

export function isConstrainedHardware(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (reducedMotion()) return true;
  if (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 2) return true;
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 && nav.deviceMemory <= 2) return true;
  if (nav.connection?.saveData === true) return true;
  return false;
}

let lowResourceMode = false;
const lowResourceListeners = new Set<() => void>();

export function isLowResourceMode(): boolean {
  return lowResourceMode || isConstrainedHardware();
}

function triggerLowResourceMode(): void {
  if (lowResourceMode) return;
  lowResourceMode = true;
  for (const fn of lowResourceListeners) fn();
}

export function resetLowResourceMode(): void {
  lowResourceMode = false;
}

// ─── the scrolling ───────────────────────────────────────────────────────────

export interface ScrollState {
  /** Where the list is. */
  pos: number;
  /** Where the wheel sent it. */
  target: number;
  /** A flick's speed, px per ms (0 when not coasting). */
  vel: number;
}

const clampTo = (y: number, max: number) => Math.max(0, Math.min(max, y));

/**
 * One frame (`dt` ms) of the list's own scrolling, `max` the furthest it goes:
 * a flick coasts and slows (an end stops it dead); else the list eases toward
 * where the wheel sent it. True while it is still moving.
 */
export function stepScroll(s: ScrollState, dt: number, max: number): boolean {
  s.target = clampTo(s.target, max);
  if (Math.abs(s.vel) > 0.005) {
    s.target = clampTo(s.target + s.vel * dt, max);
    s.vel *= Math.exp(-dt / 325);
    if (s.target <= 0 || s.target >= max) s.vel = 0;
    s.pos = s.target;
    return true;
  }
  s.vel = 0;
  if (s.pos !== s.target) {
    const next = s.pos + (s.target - s.pos) * (1 - Math.exp(-dt / 70));
    s.pos = Math.abs(s.target - next) < 0.05 ? s.target : next;
    return true;
  }
  return false;
}

/** An end's amount, eased one frame toward `want` (0 or 1) over EDGE_EASE_MS. */
export function easeAmount(cur: number, want: number, dt: number): number {
  const step = dt / EDGE_EASE_MS;
  return cur < want ? Math.min(want, cur + step) : Math.max(want, cur - step);
}

// ─── the glass ───────────────────────────────────────────────────────────────

const VS = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
const FS = `
  precision highp float;
  uniform sampler2D uTex; uniform vec2 uTexSize; uniform float uPad;
  uniform float uBotFrom; uniform float uBotAt;   // the picture holds the two ends only (see paint)
  uniform vec2 uSize; uniform float uDpr; uniform float uLen;
  uniform float uTop; uniform float uBot; uniform float uDark; uniform vec3 uSurf;
  uniform float uOp;          // the list's own opacity (it fades as a whole when another list takes its place)
  uniform float uRow;         // how far up the list's own canvas the strip being drawn sits (only the two strips are drawn, one above the other)
  const float MAG = 0.2;      // magnification: how far in the edge samples from, as a share of the strip (about 1.7x at the edge)
  const float RIM = 6.0;      // the rim: the last few px, where it refracts harder
  const float PULL = 3.0;     // how much harder, in px
  const float SPLIT = 0.15;   // colours separate this much at the rim
  const float BLUR = 4.0;     // px of softening at the very edge
  const float FADE = 0.5;     // how much of the rows gives way to the card at the very edge
  // q in the list's css px; the top half reads the top end's part of the picture, the bottom half the bottom's
  vec3 tex(vec2 q){
    float y = q.y < uSize.y * 0.5 ? q.y + uPad : uBotAt + (q.y - uBotFrom);
    return texture2D(uTex, vec2(q.x, y) / uTexSize).rgb;
  }
  vec3 frost(vec2 q, float r){
    if (r < 0.05) return tex(q);
    vec3 s = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float fi = float(i) + 0.5;
      float a = fi * 2.39996;
      s += tex(q + vec2(cos(a), sin(a)) * r * sqrt(fi / 8.0));
    }
    return s / 8.0;
  }
  void main(){
    vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - (gl_FragCoord.y + uRow)) / uDpr;   // css px from the top-left
    float dT = p.y;
    float dB = uSize.y - p.y;
    float d; float amt; float dir;
    if (dT < uLen && dT <= dB) { d = dT; amt = uTop; dir = 1.0; }            // top strip: inward is down
    else if (dB < uLen) { d = dB; amt = uBot; dir = -1.0; }                   // bottom strip: inward is up
    else { gl_FragColor = vec4(0.0); return; }
    if (amt < 0.001) { gl_FragColor = vec4(0.0); return; }
    float s = d / uLen;                       // 0 at the card's edge, 1 at the strip's inner side
    float k = (1.0 - s) * (1.0 - s);          // the lens: none inside, most at the edge
    float w = amt * k;
    float rim = amt * exp(-d / RIM);

    // magnified toward the edge: sampled from further in (straight in: a sideways lens slants the text)
    float off = MAG * uLen * w + PULL * rim;
    float r = BLUR * pow(w, 1.3);
    vec2 m = vec2(p.x, p.y + dir * off);
    vec3 col = frost(m, r);
    float op = uOp;
    // at the rim red and blue are bent a hair more and less than green (sharp samples: the shift is under a px)
    if (rim > 0.01) {
      vec3 c0 = tex(m);
      col.r += tex(vec2(p.x, p.y + dir * off * (1.0 + SPLIT * rim))).r - c0.r;
      col.b += tex(vec2(p.x, p.y + dir * off * (1.0 - SPLIT * rim))).b - c0.b;
    }

    col = mix(uSurf, col, op);              // the rows as faded as the list is

    // clear glass: a touch more vivid, then giving way to the card toward the edge
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, 1.0 + 0.25 * w);
    col = mix(col, uSurf, FADE * w);

    // light: a thin line along the card's edge, a soft glow inside it, a faint sheen across the strip
    float line = exp(-pow((d - 0.9) / 0.7, 2.0)) * amt;
    float glow = exp(-d / 6.0) * amt;
    float sheen = 0.05 * w;
    if (uDark > 0.5) {
      col += vec3(0.97, 0.98, 1.0) * (0.75 * line + 0.12 * glow) + vec3(sheen);
    } else {
      col *= mix(vec3(1.0), vec3(0.9, 0.905, 0.915), 0.7 * rim);              // a neutral edge for the light to show against
      col = mix(col, vec3(1.0), clamp(0.9 * line + sheen, 0.0, 1.0));
    }
    // over the strip's inner side the glass hands over to the list itself: no seam
    float a = smoothstep(1.0, 0.75, s) * smoothstep(0.0, 0.02, amt);
    gl_FragColor = vec4(min(col, vec3(1.0)) * a, a);
  }`;

/** A list's picture as the shader reads it, uploaded only when the picture has changed. */
interface GlTexture {
  tex: WebGLTexture | null;
  owner: number;
  version: number;
  w: number;
  h: number;
}
/** How many lists keep their picture on the GPU (the ones drawn last): several can be on screen, taking turns. */
const MAX_TEXTURES = 6;

const UNIFORMS = ['uTexSize', 'uPad', 'uBotFrom', 'uBotAt', 'uSize', 'uDpr', 'uLen', 'uTop', 'uBot', 'uDark', 'uSurf', 'uOp', 'uRow'] as const;

interface SharedGl {
  /** Holds the two strips of whichever list draws next: as large as the largest pair so far, never the list's own size. */
  cv: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  /** Most recently drawn last. */
  textures: GlTexture[];
}

// ONE shared offscreen WebGL context + compiled shader program for every
// scrolling list across the entire session: switching tabs or scrolling lists
// into view never compiles GLSL shaders or creates/destroys WebGL contexts.
let sharedGl: SharedGl | null = null;
let sharedGlFailed = false;
const contextLostListeners = new Set<() => void>();
let nextInstanceId = 1;

// ONE shared decoded SVG icon cache across every list in the app.
const SHARED_ICONS = new Icons();
const iconReadyListeners = new Set<() => void>();
SHARED_ICONS.onReady = () => {
  for (const fn of iconReadyListeners) fn();
};

function getSharedGl(): SharedGl | null {
  if (sharedGl) return sharedGl;
  if (sharedGlFailed || typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true });
  if (!gl) {
    sharedGlFailed = true;
    return null;
  }
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    sharedGlFailed = true;
    return null;
  }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  cv.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    sharedGl = null;
    sharedGlFailed = true;
    for (const fn of contextLostListeners) fn();
  });
  const u = {} as SharedGl['u'];
  for (const name of UNIFORMS) u[name] = gl.getUniformLocation(prog, name);
  sharedGl = { cv, gl, u, textures: [] };
  return sharedGl;
}

/** Bind `owner`'s texture, holding `pic` as it is at `version`. */
function bindPicture(g: SharedGl, owner: number, version: number, pic: HTMLCanvasElement): void {
  const { gl, textures } = g;
  const at = textures.findIndex((x) => x.owner === owner);
  let t = at < 0 ? undefined : textures.splice(at, 1)[0];
  if (!t) {
    // a new one, or the one longest undrawn, made this list's
    t = textures.length >= MAX_TEXTURES ? textures.shift() : undefined;
    if (t) t.version = -1;
    else {
      t = { tex: gl.createTexture(), owner, version: -1, w: 0, h: 0 };
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    t.owner = owner;
  }
  textures.push(t);
  gl.bindTexture(gl.TEXTURE_2D, t.tex);
  if (t.version === version) return;
  if (t.w !== pic.width || t.h !== pic.height) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pic);
    t.w = pic.width;
    t.h = pic.height;
  } else {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, pic);
  }
  t.version = version;
}

/** `owner` is done with its texture. */
function dropPicture(owner: number): void {
  const at = sharedGl?.textures.findIndex((x) => x.owner === owner) ?? -1;
  if (sharedGl && at >= 0) sharedGl.gl.deleteTexture(sharedGl.textures.splice(at, 1)[0]!.tex);
}

// A pen pans like a finger, but nothing says beforehand that there is one (as `any-pointer:
// coarse` does for touch): the first sign of it turns the lists' touch-action on (theme.css).
if (typeof window !== 'undefined') {
  const onPen = (e: PointerEvent) => {
    if (e.pointerType !== 'pen') return;
    document.documentElement.classList.add('px-pen');
    window.removeEventListener('pointerover', onPen, true);
  };
  window.addEventListener('pointerover', onPen, { capture: true, passive: true });
}

/** Pre-compile the shared edge-glass shader once during idle so first scroll has zero hitch. */
export function warmGlassEdges(): void {
  if (isLowResourceMode() || !webglAvailable()) return;
  getSharedGl();
}

const COSMETIC_TRANSITIONS = new Set([
  'color',
  'background-color',
  'border-color',
  'border-top-color',
  'border-bottom-color',
  'border-left-color',
  'border-right-color',
  'fill',
  'stroke',
  'outline-color',
  'box-shadow',
]);

interface Surface {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function makeSurface(): Surface | null {
  const cv = document.createElement('canvas');
  cv.className = 'px-rows-glass';
  cv.setAttribute('aria-hidden', 'true');
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  return { cv, ctx };
}

const smooth = (x: number) => x * x * (3 - 2 * x);
const editable = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

export interface CachedRow {
  cv: HTMLCanvasElement;
  w: number;
  h: number;
  dpr: number;
  bg: string;
  /** Has to be drawn again before it is used. */
  dirty: boolean;
  /** Drawn without an icon whose image was still being made. */
  waiting: boolean;
  /** Counts its drawings: two pictures made of the same drawings are the same picture. */
  drawing: number;
}

/**
 * The rows' pictures, the one used last at the end. Each is as large as its row, so
 * a long list would come to hold hundreds of MB: what has gone unused longest is let
 * go once they add up to more than what is worth keeping.
 */
export class RowCache<K = HTMLElement, V extends Pick<CachedRow, 'w' | 'h' | 'dpr'> = CachedRow> {
  private readonly map = new Map<K, V>();
  /** Together, in device px. */
  private held = 0;
  private static area(v: Pick<CachedRow, 'w' | 'h' | 'dpr'>): number {
    return Math.ceil(v.w * v.dpr) * Math.ceil(v.h * v.dpr);
  }
  get size(): number {
    return this.map.size;
  }
  get area(): number {
    return this.held;
  }
  /** `use`: it is being drawn now (else it is only looked at). */
  get(k: K, use = false): V | undefined {
    const v = this.map.get(k);
    if (v && use) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: K, v: V): void {
    this.delete(k);
    this.map.set(k, v);
    this.held += RowCache.area(v);
  }
  delete(k: K): V | undefined {
    const v = this.map.get(k);
    if (!v) return undefined;
    this.map.delete(k);
    this.held -= RowCache.area(v);
    return v;
  }
  /** Let the longest unused go while they take up more than `area` and there are more than `least`. */
  trim(area: number, least: number): V[] {
    const out: V[] = [];
    for (const k of this.map.keys()) {
      if (this.held <= area || this.map.size <= least) break;
      out.push(this.delete(k)!);
    }
    return out;
  }
  clear(): V[] {
    const out = [...this.map.values()];
    this.map.clear();
    this.held = 0;
    return out;
  }
  values(): IterableIterator<V> {
    return this.map.values();
  }
}

/** One strip of a tall row's content: which, the css px of the content it starts at, and the canvas row (device px) it goes on. */
export interface Tile {
  k: number;
  y: number;
  dest: number;
}

/** A tile's height in device px. */
export const tileHeight = (dpr: number) => Math.round(64 * dpr);

/**
 * The tiles that cover `part` css px of a canvas from `at`, showing a list's content
 * from `contentFrom` on. Every tile lands on a whole device row, so it is copied as
 * it is, never resampled, and what is in it sits exactly where painting it straight
 * onto the canvas would have put it: the fraction of a device px the content is off
 * by (`frac`, the same all the way through a scroll) is drawn into the tile.
 */
export function tilesFor(at: number, contentFrom: number, part: number, dpr: number): { frac: number; tiles: Tile[] } {
  const T = tileHeight(dpr);
  let d0 = (at - contentFrom) * dpr;
  if (Math.abs(d0 - Math.round(d0)) < 1e-3) d0 = Math.round(d0); // scrollTop comes back a hair off whole
  const base = Math.floor(d0);
  const frac = d0 - base;
  const from = Math.floor((at * dpr - base) / T);
  const to = Math.floor((Math.ceil((at + part) * dpr) - 1 - base) / T);
  const tiles: Tile[] = [];
  for (let k = from; k <= to; k++) tiles.push({ k, y: (k * T - frac) / dpr, dest: k * T + base });
  return { frac, tiles };
}

/** What a tile is drawn from reaches this far past it (css px): a block's text can hang out of its box. */
const TILE_SLACK = 32;
/** The most tiles kept. */
const MAX_TILES = 16;
/** Tiles are for one stretch of scrolling: after this long unused (ms) they are drawn afresh. */
const TILE_REST_MS = 150;
/** A hovered block's look reaches this far past its box (its shadow and lift). */
const HOVER_REACH = 40;
/** Spare canvases a list keeps for its next pictures. */
const MAX_SPARE = 4;
/** Rows a list always keeps the pictures of, whatever they take up. */
const MIN_ROWS_KEPT = 16;
/** A list out of view this long (ms) gives its canvases back. */
const RELEASE_MS = 5000;
/** Rows whose icons are made as the glass turns on; the rest wait for idle moments, this many at a time. */
const ICON_ROWS_FIRST = 40;
const ICON_ROWS_IDLE = 200;

let drawings = 0;

const rowTop = (list: HTMLElement, el: HTMLElement): number =>
  el.offsetTop - (el.offsetParent === list ? 0 : list.offsetTop);

const rowLeft = (list: HTMLElement, el: HTMLElement): number =>
  el.offsetLeft - (el.offsetParent === list ? 0 : list.offsetLeft);

/** Binary search for the first child row whose bottom edge reaches `bandTop` (in list offset coordinates). */
function firstOverlappingChild(list: HTMLElement, children: HTMLCollection, bandTop: number): number {
  let lo = 0;
  let hi = children.length - 1;
  let ans = children.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const el = children[mid] as HTMLElement;
    if (rowTop(list, el) + el.offsetHeight >= bandTop) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function directChild(list: HTMLElement, node: Node | null): HTMLElement | null {
  for (let cur: Node | null = node; cur && cur !== list; cur = cur.parentNode) {
    if (cur.parentNode === list && cur instanceof HTMLElement) return cur;
  }
  return null;
}

/** The outermost element in `row` the pointer has entered or left with this event; `row` itself when that can't be told. */
function hoverChanged(e: Event, row: HTMLElement): Element {
  const other = (e as PointerEvent).relatedTarget;
  if (!(e.target instanceof Element) || !(other instanceof Node)) return row;
  let el: Element = e.target;
  while (el !== row && el.parentElement && !el.parentElement.contains(other)) el = el.parentElement;
  return el;
}

/** Run `fn` when the browser is idle (or soon, where it can't say). Returns a cancel. */
function idly(fn: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(fn, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(fn, 200);
  return () => clearTimeout(id);
}

/** Give a canvas's memory back now rather than when it is collected. */
const free = (cv: HTMLCanvasElement) => {
  cv.width = cv.height = 0;
};

/**
 * Whether `list` is drawn at another size right now because something it is in is
 * being animated (the Agenda's sheet zooming out of a plan's card). The picture is
 * taken from where things are on screen, so one taken now would keep that size.
 * Already `waiting` for it, the animation has to be over: its last frames are too
 * close to full size to tell apart, but not there yet.
 */
export function isBeingScaled(list: HTMLElement, waiting = false): boolean {
  const { offsetWidth: w, offsetHeight: h } = list;
  if (!(w > 0 && h > 0)) return false;
  const r = list.getBoundingClientRect();
  if (!waiting && Math.abs(r.width - w) <= 1 && Math.abs(r.height - h) <= 1) return false;
  for (let el: HTMLElement | null = list; el; el = el.parentElement) {
    if (el.getAnimations?.().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)) return true;
  }
  return false;
}

/**
 * Give `list` (the scroller inside `card`) glass ends. Does nothing without
 * WebGL; sets nothing up until the list first has something to scroll. Returns
 * what takes it all down again. Falls back to a lightweight CSS fade + native
 * compositor scrolling (`LITE_CLASS`) on constrained hardware or sustained
 * frame drops.
 *
 * A list that has nothing to scroll costs next to nothing: it is only watched for
 * coming into view, and hears from useScrollFade (`px-overflow`) when it starts or
 * stops having more than it can show. The rest (its rows watched for changes, the
 * wheel and touch taken over) is there only in between, so the browser can scroll
 * the page over a short list without asking anyone.
 *
 * `onMove` hears each scroll position the glass itself sets, in the frame it
 * sets it — for a list kept level with another (the Agenda's two-week rows),
 * which would otherwise follow a frame late, on the `scroll` event.
 */
export function attachGlassEdges(card: HTMLElement, list: HTMLElement, opts: { onMove?: (top: number) => void } = {}): () => void {
  if (isLowResourceMode()) {
    card.classList.add(LITE_CLASS);
    return () => {
      card.classList.remove(LITE_CLASS);
    };
  }
  if (!webglAvailable()) return () => {};

  const instanceId = nextInstanceId++;
  let live = true;
  let surf: Surface | null = null;
  let failed = false;
  let on = false; // glass mode: the list scrolls itself and the glass is drawn
  let inView = false;
  let pic: HTMLCanvasElement | null = null;
  let pc: CanvasRenderingContext2D | null = null;
  let picVersion = 0;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let len = MAX_LEN;

  const s: ScrollState = { pos: 0, target: 0, vel: 0 };
  /** The scrollTop this module last set: a scroll anywhere else is someone else's. */
  let mine = 0;
  const amt = { top: 0, bot: 0 };
  const stale = { top: true, bot: true }; // each end's part of the picture may be out of date
  /** What each part of the picture was made of: the same again is the same picture. */
  const made = { top: '', bot: '' };
  let drawn = ''; // what is on the canvas ('' for nothing)
  let waiting = false; // a repaint is due once the list is back at its own size (isBeingScaled)
  let raf = 0;
  let last = 0;
  let animating = false;
  let listFading = false;
  let slowFrames = 0;
  let cachedBg = '';
  let cachedDark = false;
  let cachedSurf: [number, number, number, number] = [255, 255, 255, 1];

  // ── what the picture is made from ──
  const rowCache = new RowCache();
  const tiles = new Map<string, { cv: HTMLCanvasElement; top: number; drawing: number }>();
  const spare: HTMLCanvasElement[] = [];
  let tilesUsed = 0;
  let tilesTimer: ReturnType<typeof setTimeout> | undefined;
  /** Something in a tall row has just changed or started moving: no tiles until nothing in the list moves. */
  let unsettled = false;
  /** When something in the list last changed: until it has rested, tiles would be made only to be thrown away. */
  let changedAt = -Infinity;
  /** An icon was missing from something other than a cached row. */
  let missing = false;

  /** A canvas of this size, a spare one when there is one. The caller paints all of it. */
  const takeCanvas = (w: number, h: number): HTMLCanvasElement => {
    const cv = spare.pop() ?? document.createElement('canvas');
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    return cv;
  };
  const giveBack = (cv: HTMLCanvasElement) => {
    if (spare.length < MAX_SPARE) spare.push(cv);
    else free(cv);
  };
  const dropTiles = () => {
    for (const t of tiles.values()) giveBack(t.cv);
    tiles.clear();
  };
  /** Drop the tiles that show any of this stretch of the content (css px from its top). */
  const dropTilesAt = (top: number, bottom: number) => {
    for (const [key, t] of tiles) {
      if (t.top > bottom || t.top + tileHeight(dpr) / dpr < top) continue;
      tiles.delete(key);
      giveBack(t.cv);
    }
  };
  const restTiles = () => {
    tilesTimer = undefined;
    const idle = performance.now() - tilesUsed;
    if (idle >= TILE_REST_MS) dropTiles();
    else tilesTimer = setTimeout(restTiles, TILE_REST_MS - idle);
  };

  const maxPos = () => Math.max(0, list.scrollHeight - list.clientHeight);
  /** Browser-clamped bottom ceiling (handles subpixel rounding on 125%/150% DPI). */
  let ceiling: number | null = null;
  const effMax = () => (ceiling === null ? maxPos() : Math.min(maxPos(), ceiling));
  const scrollable = () => list.scrollHeight - list.clientHeight > 1;

  // ── sizes (only when they change: the card growing around the list is no reason to repaint) ──
  let sized = '';
  /** Measure the list; hands back what sets the canvas to it. */
  const size = (): (() => void) => {
    const left = `${list.offsetLeft + list.clientLeft}px`;
    const top = `${list.offsetTop + list.clientTop}px`;
    const d = Math.min(window.devicePixelRatio || 1, 2);
    const w = list.clientWidth;
    const h = list.clientHeight;
    const key = `${w}x${h}@${d}`;
    const bg = key !== sized && w > 0 && h > 0 ? backdrop(list) : null;
    return () => {
      if (!surf) return;
      const { cv } = surf;
      if (cv.style.left !== left) cv.style.left = left;
      if (cv.style.top !== top) cv.style.top = top;
      if (key === sized) return;
      sized = key;
      dpr = d;
      W = w;
      H = h;
      if (bg === null) return;
      const cw = Math.round(W * dpr);
      const ch = Math.round(H * dpr);
      if (cv.width !== cw || cv.height !== ch) {
        cv.width = cw;
        cv.height = ch;
        drawn = '';
      }
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      len = Math.min(MAX_LEN, Math.round(H * MAX_SHARE));
      cachedBg = bg;
      cachedDark = isDark(bg);
      cachedSurf = parseColor(bg) ?? [255, 255, 255, 1];
      dropTiles();
      stale.top = stale.bot = true;
    };
  };

  /** Where the list's box starts on the page (client px). */
  const origin = () => {
    const o = list.getBoundingClientRect();
    return { x: o.left + list.clientLeft, y: o.top + list.clientTop };
  };

  /** A row's own picture, drawn if there is none or it is out of date. */
  const rowPicture = (row: HTMLElement, rw: number, rh: number, bg: string): CachedRow | null => {
    const had = rowCache.get(row, true);
    if (had && !had.dirty && had.w === rw && had.h === rh && had.dpr === dpr && had.bg === bg) return had;
    const cw = Math.ceil(rw * dpr);
    const ch = Math.ceil(rh * dpr);
    const cv = had?.cv ?? takeCanvas(cw, ch);
    if (cv.width !== cw || cv.height !== ch) {
      cv.width = cw;
      cv.height = ch;
    }
    const rc = cv.getContext('2d');
    if (!rc) return null;
    rc.setTransform(dpr, 0, 0, dpr, 0, 0);
    rc.fillStyle = bg;
    rc.fillRect(0, 0, rw, rh);
    // the row whole, its own box included: a list row's background and the rule
    // under it, or a card's outline, rounding and coloured edge (the Agenda's
    // To schedule cards), drawn by the same painter as what is inside it
    const rb = row.getBoundingClientRect();
    const entry: CachedRow = { cv, w: rw, h: rh, dpr, bg, dirty: false, waiting: false, drawing: ++drawings };
    paintTree(rc, row, {
      ox: rb.left,
      oy: rb.top,
      icons: SHARED_ICONS,
      rootOpacity: true,
      withRoot: true,
      onMissing: () => {
        entry.waiting = true;
      },
    });
    rowCache.set(row, entry);
    return entry;
  };

  /**
   * A row too tall for a picture of its own (the Agenda's 24 hours, a row with a long
   * steps panel open), in strips of its content: scrolling moves the same strips along
   * instead of painting what shows from the page again each frame. Nothing under a
   * glass list is `sticky` or `fixed`, so its content moves as one, as the strips do.
   */
  const tilePicture = ({ k, y, dest }: Tile, frac: number, bg: string, o: { x: number; y: number }, oy: number) => {
    const key = `${frac.toFixed(3)}:${k}`;
    let tile = tiles.get(key);
    if (tile) tiles.delete(key);
    else {
      const T = tileHeight(dpr);
      const cv = takeCanvas(Math.round(W * dpr), T);
      const c = cv.getContext('2d');
      if (!c) return null;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = bg;
      c.fillRect(0, 0, cv.width, T);
      // the very sums the picture itself would be painted with, moved up by whole device px
      c.setTransform(dpr, 0, 0, dpr, 0, -dest);
      const top = o.y - list.scrollTop + y; // client px
      paintTree(c, list, {
        ox: o.x,
        oy,
        icons: SHARED_ICONS,
        rootOpacity: false,
        bands: [{ top: top - TILE_SLACK, bottom: top + T / dpr + TILE_SLACK }],
        onMissing: () => {
          missing = true;
        },
      });
      tile = { cv, top: y, drawing: ++drawings };
    }
    tiles.set(key, tile); // most recent last
    return tile;
  };

  /** Nothing in the list is on its way anywhere (what pulses forever is looked after in `frame`). */
  const settled = (): boolean => {
    if (!unsettled) return true;
    if (performance.now() - changedAt < TILE_REST_MS) return false;
    for (const a of list.getAnimations?.({ subtree: true }) ?? []) {
      if (a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity) return false;
    }
    unsettled = false;
    dropTiles();
    return true;
  };

  /**
   * The picture: only what the glass shows, the rows at each end as they sit right
   * now. Two parts, one above the other: the top end (from PAD above the list to
   * REACH past its strip), then the bottom end (from REACH before its strip to PAD
   * below the list); the shader reads each from its own part. Only the parts asked
   * for are looked at, and only one made of something else than it was is painted.
   */
  const paint = (top: boolean, bot: boolean) => {
    if (!surf || !(W > 0 && H > 0)) return;
    if (!pic) {
      pic = document.createElement('canvas');
      pc = pic.getContext('2d');
    }
    const c = pc;
    if (!c) return;
    const part = len + REACH + PAD;
    const pw = Math.round(W * dpr);
    const ph = Math.round(part * 2 * dpr);
    if (pic.width !== pw || pic.height !== ph) {
      pic.width = pw;
      pic.height = ph;
      made.top = made.bot = '';
      top = bot = true;
    }
    const bg = cachedBg;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);

    const children = list.children;
    const scrollY = list.scrollTop;
    const maxRowH = part * 2;
    let at0: { x: number; y: number } | null = null;
    const box = () => (at0 ??= origin());
    let changed = false;
    const begin = (at: number) => {
      changed = true;
      c.save();
      c.beginPath();
      c.rect(0, at, W, part);
      c.clip();
      c.fillStyle = bg;
      c.fillRect(0, at, W, part);
    };
    const paintPart = (end: 'top' | 'bot', at: number, contentFrom: number) => {
      const contentTo = contentFrom + part;
      // what the part is made of: rows as they were last drawn, each where it goes
      const rows: { cv: HTMLCanvasElement; x: number; y: number; w: number; h: number }[] = [];
      let sig = `${bg}|${part}`;
      let how: 'rows' | 'tiles' | 'page' = children.length > 0 ? 'rows' : 'page';
      for (let idx = firstOverlappingChild(list, children, contentFrom); idx < children.length; idx++) {
        const child = children[idx] as HTMLElement;
        const y = rowTop(list, child);
        if (y > contentTo) break;
        // Rows opening or closing are painted straight from the page, as they move
        if (child.classList.contains('px-row-ghost') || child.classList.contains('px-row-in')) {
          how = 'page';
          break;
        }
        const rw = child.offsetWidth;
        const rh = child.offsetHeight;
        if (rw <= 0 || rh <= 0) continue;
        if (rh > maxRowH) {
          how = 'tiles';
          continue;
        }
        if (how !== 'rows') continue;
        const row = rowPicture(child, rw, rh, bg);
        if (!row) {
          how = 'page';
          break;
        }
        const dx = rowLeft(list, child) - list.clientLeft;
        const dy = at + (y - contentFrom);
        rows.push({ cv: row.cv, x: dx, y: dy, w: rw, h: rh });
        sig += `|${row.drawing}@${dx},${dy}`;
      }
      if (how === 'rows') {
        if (sig === made[end]) return;
        begin(at);
        for (const r of rows) c.drawImage(r.cv, r.x, r.y, r.w, r.h);
        c.restore();
        made[end] = sig;
        return;
      }
      if (how === 'tiles' && settled()) {
        const now = performance.now();
        if (now - tilesUsed > TILE_REST_MS) dropTiles();
        tilesUsed = now;
        tilesTimer ??= setTimeout(restTiles, TILE_REST_MS);
        const plan = tilesFor(at, contentFrom, part, dpr);
        const oy = box().y + (contentFrom - scrollY) - at;
        const got = plan.tiles.map((t) => ({ dest: t.dest, tile: tilePicture(t, plan.frac, bg, box(), oy) }));
        if (got.every((g) => g.tile)) {
          for (const g of got) sig += `|${g.tile!.drawing}@${g.dest}`;
          if (sig === made[end]) return;
          begin(at);
          c.setTransform(1, 0, 0, 1, 0, 0); // device px (the clip stays)
          for (const g of got) c.drawImage(g.tile!.cv, 0, g.dest);
          c.restore();
          made[end] = sig;
          while (tiles.size > MAX_TILES) {
            const [key, t] = tiles.entries().next().value!;
            tiles.delete(key);
            giveBack(t.cv);
          }
          return;
        }
      }
      begin(at);
      const clientFrom = box().y + (contentFrom - scrollY);
      paintTree(c, list, {
        ox: box().x,
        oy: clientFrom - at,
        icons: SHARED_ICONS,
        rootOpacity: false,
        bands: [{ top: clientFrom, bottom: clientFrom + part }],
        onMissing: () => {
          missing = true;
        },
      });
      c.restore();
      made[end] = '';
    };
    if (top) paintPart('top', 0, scrollY - PAD);
    if (bot) paintPart('bot', part, scrollY + H - len - REACH);
    if (changed) picVersion += 1;
    if (top) stale.top = false;
    if (bot) stale.bot = false;
    // enough for a row's way from one end to the other, so scrolling draws each once
    for (const gone of rowCache.trim(2.5 * W * H * dpr * dpr, MIN_ROWS_KEPT)) giveBack(gone.cv);
  };

  const draw = () => {
    const waited = waiting;
    waiting = false;
    if (!surf || !on) return;
    const { cv, ctx } = surf;
    const top = smooth(amt.top);
    const bot = smooth(amt.bot);
    // how much of each end's glass is drawn right now (for the tests: a canvas can't be read back)
    const dt = String(Math.round(top * 1000) / 1000);
    const db = String(Math.round(bot * 1000) / 1000);
    if (cv.dataset.top !== dt) cv.dataset.top = dt;
    if (cv.dataset.bot !== db) cv.dataset.bot = db;
    if (top < 0.001 && bot < 0.001) {
      if (drawn) {
        ctx.clearRect(0, 0, cv.width, cv.height);
        drawn = '';
      }
      return;
    }
    const g = getSharedGl();
    if (!g) {
      onContextLost();
      return;
    }
    const pt = top >= 0.001 && stale.top;
    const pb = bot >= 0.001 && stale.bot;
    if (pt || pb || !pic) {
      waiting = isBeingScaled(list, waited);
      if (!waiting) paint(pt || !pic, pb || !pic);
      // until then the last picture, which the zoom scales with the list — if there is one this size
      else if (!pic || pic.width !== Math.round(W * dpr)) return;
    }
    if (!pic || !(W > 0 && H > 0)) return;

    const listOp = listFading ? parseFloat(getComputedStyle(list).opacity) : 1;
    const op = Number.isNaN(listOp) ? 1 : listOp;
    // the same picture through the same glass as last time: it is there already
    const now = `${picVersion}|${top}|${bot}|${op}|${sized}|${cachedBg}`;
    if (now === drawn) return;

    const cw = cv.width;
    const ch = cv.height;
    const { gl, u } = g;
    const strip = Math.min(ch, Math.ceil((len * ch) / H) + 1);
    // the two strips one above the other, and nothing else: the middle of the list is
    // left alone, and what is copied out of the shared canvas stays small
    if (g.cv.width < cw || g.cv.height < strip * 2) {
      g.cv.width = Math.max(g.cv.width, cw);
      g.cv.height = Math.max(g.cv.height, strip * 2);
    }
    gl.viewport(0, 0, cw, strip * 2);
    const part = len + REACH + PAD;
    gl.uniform2f(u.uTexSize, W, part * 2);
    gl.uniform1f(u.uPad, PAD);
    gl.uniform1f(u.uBotFrom, H - len - REACH);
    gl.uniform1f(u.uBotAt, part);
    gl.uniform2f(u.uSize, W, H);
    gl.uniform1f(u.uDpr, cw / W);
    gl.uniform1f(u.uLen, len);
    bindPicture(g, instanceId, picVersion, pic);

    const sc = cachedSurf;
    gl.uniform3f(u.uSurf, sc[0] / 255, sc[1] / 255, sc[2] / 255);
    gl.uniform1f(u.uDark, cachedDark ? 1 : 0);
    gl.uniform1f(u.uTop, top);
    gl.uniform1f(u.uBot, bot);
    gl.uniform1f(u.uOp, op);
    // (every pixel of a strip is written, so there is nothing to clear first)
    gl.enable(gl.SCISSOR_TEST);
    if (top >= 0.001) {
      gl.uniform1f(u.uRow, ch - strip * 2);
      gl.scissor(0, strip, cw, strip);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (bot >= 0.001) {
      gl.uniform1f(u.uRow, 0);
      gl.scissor(0, 0, cw, strip);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);

    // Blit only the rendered end strip(s) onto this list's lightweight 2D canvas.
    const from = g.cv.height - strip * 2;
    ctx.clearRect(0, 0, cw, strip);
    ctx.clearRect(0, ch - strip, cw, strip);
    if (top >= 0.001) ctx.drawImage(g.cv, 0, from, cw, strip, 0, 0, cw, strip);
    if (bot >= 0.001) ctx.drawImage(g.cv, 0, from + strip, cw, strip, 0, ch - strip, cw, strip);
    drawn = now;
  };

  /** Which ends have more behind them (useScrollFade's rule). */
  const ends = () =>
    scrollable()
      ? { top: list.scrollTop > 1 ? 1 : 0, bot: list.scrollTop + list.clientHeight < list.scrollHeight - 1 ? 1 : 0 }
      : null;

  // ── each frame: where the list is, then the glass drawn from it ──
  let press: { id: number; y: number; last: number; t: number; from: number; live: boolean } | null = null;
  const frame = (now: number) => {
    raf = 0;
    if (!on) return;
    const rawDt = last ? now - last : 16;
    const dt = Math.min(rawDt, 64);
    last = now;
    let moving = false;
    const max = effMax();

    // 1. where the list is this frame. Moved by someone else since the last one
    // (a row it is kept level with) and the `scroll` event not in yet: take that
    // as where it is — else this frame would put the old place back.
    catchUp();
    if (press?.live) moving = true;
    else moving = stepScroll(s, dt, max) || moving;
    const y = Math.round(s.pos * dpr) / dpr; // on whole device pixels: no shimmer in the text
    const scrolledThisFrame = Math.abs(list.scrollTop - y) > 0.01;
    if (scrolledThisFrame) {
      const before = list.scrollTop;
      list.scrollTop = y;
      const after = list.scrollTop;
      mine = after;
      if (Math.abs(after - before) > 0.01) stale.top = stale.bot = true;
      opts.onMove?.(after);
      // Subpixel rounding can clamp scrollTop just short of scrollHeight - clientHeight;
      // remember the true ceiling so wheel/touch at the bottom hands off cleanly.
      if (y > 0 && after < y - 0.5 && after >= maxPos() - 1.5) {
        ceiling = after;
        s.pos = s.target = after;
      }
    }

    // 2. each end's glass, eased in and out
    const e = ends();
    if (!e) {
      // nothing to scroll: gone at once, as the CSS one is
      amt.top = 0;
      amt.bot = 0;
    } else if (reducedMotion()) {
      amt.top = e.top;
      amt.bot = e.bot;
    } else {
      const top = easeAmount(amt.top, e.top, dt);
      const bot = easeAmount(amt.bot, e.bot, dt);
      if (top !== amt.top || bot !== amt.bot) moving = true;
      amt.top = top;
      amt.bot = bot;
    }

    // rows animating (opening, closing, sliding up) are painted as they go —
    // repainting only the end they overlap and leaving stationary rows cached.
    // An infinite animation (the Agenda's pulsing now mark) keeps the loop awake
    // only while it sits under an end strip.
    if (animating && (amt.top > 0 || amt.bot > 0)) {
      const o = origin();
      let anyRunning = false;
      let anyListAnim = false;
      for (const a of list.getAnimations?.({ subtree: true }) ?? []) {
        if (a.playState !== 'running') continue;
        const forever = a.effect?.getComputedTiming().iterations === Infinity;
        const el = (a.effect as KeyframeEffect | null)?.target;
        if (el === list) {
          anyRunning = true;
          anyListAnim = true;
          if (!forever) moving = true;
          continue; // the list fading as a whole: the shader fades the picture with it (uOp)
        }
        const b = el?.getBoundingClientRect();
        const inTop = !b || (b.bottom >= o.y - PAD && b.top <= o.y + len + REACH);
        const inBot = !b || (b.bottom >= o.y + H - len - REACH && b.top <= o.y + H + PAD);
        if (!inTop && !inBot) {
          if (!forever) anyRunning = true;
          continue; // middle-of-list animation never touches either glass strip
        }
        anyRunning = true;
        if (el instanceof Element) {
          const row = directChild(list, el);
          const cached = row && rowCache.get(row);
          if (cached) cached.dirty = true;
        }
        if (tiles.size > 0) {
          const y0 = o.y - list.scrollTop;
          if (b) dropTilesAt(b.top - y0 - HOVER_REACH, b.bottom - y0 + HOVER_REACH);
          else dropTiles();
        }
        if (inTop) stale.top = true;
        if (inBot) stale.bot = true;
        if (!forever || inTop || inBot) moving = true;
      }
      listFading = anyListAnim;
      if (!anyRunning) animating = false;
    } else if (!animating) {
      listFading = false;
    }

    // 3. the glass, from the rows exactly where they are now
    const t0 = performance.now();
    draw();
    const paintMs = performance.now() - t0;

    // Watchdog: if actively scrolling drops frames repeatedly, switch to native compositor scrolling.
    if (scrolledThisFrame && (paintMs > 12 || rawDt > 34)) {
      slowFrames += 1;
      if (slowFrames >= 6) {
        triggerLowResourceMode();
        return;
      }
    } else {
      slowFrames = 0;
    }

    if (moving || waiting) kick();
    else last = 0;
  };
  const kick = () => {
    if (on && !raf) raf = requestAnimationFrame(frame);
  };
  /** Moved by someone else, and the `scroll` event not in yet: that is where the list is now. */
  const catchUp = () => {
    if (press?.live || Math.abs(list.scrollTop - mine) < 0.5) return;
    mine = list.scrollTop;
    s.pos = s.target = mine;
    s.vel = 0;
    stale.top = stale.bot = true;
  };
  const touched = () => {
    stale.top = stale.bot = true;
    kick();
  };
  /** An icon someone was missing is ready: only what was drawn without one is drawn again. */
  const iconReady = () => {
    let any = missing;
    missing = false;
    if (any) dropTiles();
    for (const row of rowCache.values()) {
      if (!row.waiting) continue;
      row.dirty = true;
      any = true;
    }
    if (any) touched();
  };
  const touchedRow = (e: Event) => {
    const row = directChild(list, e.target as Node | null);
    if (!row) return;
    const cached = rowCache.get(row);
    if (cached) cached.dirty = true;
    let topPos = rowTop(list, row) - list.scrollTop;
    let botPos = topPos + row.offsetHeight;
    if (row.offsetHeight > (len + REACH + PAD) * 2) {
      // a row drawn in strips: only what the pointer went into or out of looks different
      const el = hoverChanged(e, row);
      if (el === row) dropTiles();
      else {
        const o = origin();
        const b = el.getBoundingClientRect();
        topPos = b.top - o.y - HOVER_REACH;
        botPos = b.bottom - o.y + HOVER_REACH;
        dropTilesAt(topPos + list.scrollTop, botPos + list.scrollTop);
      }
    }
    let hit = false;
    if (botPos >= -PAD && topPos <= len + REACH) {
      stale.top = true;
      hit = true;
    }
    if (botPos >= H - len - REACH && topPos <= H + PAD) {
      stale.bot = true;
      hit = true;
    }
    if (hit) kick();
  };
  // something in the list starts moving: only follow animations that touch an end strip
  // (hovering a task or pulsing the now-mark in the middle of the list must not trigger a 60fps repaint storm)
  const started = (e: Event) => {
    if (e.target === list) {
      listFading = true;
      animating = true;
      kick();
      return;
    }
    unsettled = true;
    if (e.target instanceof Element) {
      const o = origin();
      const b = e.target.getBoundingClientRect();
      const inTop = b.bottom >= o.y - PAD && b.top <= o.y + len + REACH;
      const inBot = b.bottom >= o.y + H - len - REACH && b.top <= o.y + H + PAD;
      if (!inTop && !inBot) return;
      const row = directChild(list, e.target);
      const cached = row && rowCache.get(row);
      if (cached) cached.dirty = true;
      if (inTop) stale.top = true;
      if (inBot) stale.bot = true;
      // A one-shot cosmetic hover color transition only needs the dirty-row repaint,
      // not a continuous 60fps getAnimations polling loop.
      if (e instanceof TransitionEvent && COSMETIC_TRANSITIONS.has(e.propertyName)) {
        kick();
        return;
      }
      animating = true;
      kick();
      return;
    }
    animating = true;
    touched();
  };

  // ── modes ──
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  /** Give back everything the glass has painted (it is painted again when wanted). */
  const release = () => {
    releaseTimer = undefined;
    clearTimeout(tilesTimer);
    tilesTimer = undefined;
    dropTiles();
    for (const row of rowCache.clear()) free(row.cv);
    for (const cv of spare.splice(0)) free(cv);
    if (pic) free(pic);
    pic = pc = null;
    made.top = made.bot = '';
    dropPicture(instanceId);
    if (surf) free(surf.cv);
    sized = '';
    drawn = '';
  };
  /** Turn the glass on: measured, then set, then drawn, each with whatever other lists are doing the same. */
  const turnOn = (easeIn: boolean) =>
    measured(() => {
      if (!surf || on) return null;
      s.pos = s.target = mine = list.scrollTop;
      s.vel = 0;
      const e = ends();
      amt.top = easeIn ? 0 : (e?.top ?? 0);
      amt.bot = easeIn ? 0 : (e?.bot ?? 0);
      const set = size();
      return () => {
        if (!surf || on) return;
        on = true;
        card.classList.add(GLASS_CLASS);
        surf.cv.style.display = '';
        set();
        stale.top = stale.bot = true;
        measured(() => {
          draw();
          kick();
          return null;
        });
      };
    });
  const turnOff = () => {
    if (!surf || !on) return;
    on = false;
    card.classList.remove(GLASS_CLASS);
    surf.cv.style.display = 'none';
    s.vel = 0;
    press = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
  };
  const teardownSurface = () => {
    if (!surf) return;
    turnOff();
    clearTimeout(releaseTimer);
    release();
    surf.cv.remove();
    surf = null;
  };
  const onContextLost = () => {
    teardownSurface();
    disarm();
    failed = true;
  };
  contextLostListeners.add(onContextLost);

  /**
   * The first time there's something to scroll (and the card is near the viewport): the glass, if WebGL will have it.
   * `easeIn`: it was there before and the list only just has something to scroll again.
   */
  const ensure = (easeIn = false) => {
    if (on || failed || !live || !inView || isLowResourceMode()) return;
    measured(() => {
      if (on || failed || !live || !inView || !scrollable()) return null;
      const typing = typingUnderGlass();
      return () => {
        if (on || failed || !live) return;
        if (!surf) {
          surf = getSharedGl() && makeSurface();
          if (!surf) {
            failed = true;
            return;
          }
          surf.cv.style.display = 'none';
          card.appendChild(surf.cv);
          makeIcons();
        }
        arm();
        if (!typing) turnOn(easeIn);
      };
    });
  };

  /** Have the rows' icons ready before they come under an end: the first rows' now, the rest a few at a time. */
  let stopIcons = () => {};
  const makeIcons = () => {
    const rows = Array.from(list.children);
    const some = (from: number, count: number) => {
      for (const row of rows.slice(from, from + count)) if (row.isConnected) SHARED_ICONS.start(row);
      if (from + count < rows.length) stopIcons = idly(() => some(from + count, ICON_ROWS_IDLE));
    };
    // (measuring: with the other lists', once they have all been written to)
    measured(() => {
      if (live) some(0, ICON_ROWS_FIRST);
      return null;
    });
  };

  const onLowResource = () => {
    // mostly in the middle of a scroll, whose slow frames set this off: the browser takes it the rest of the way
    const to = on && !press && Math.abs(s.target - list.scrollTop) > 0.5 ? s.target : null;
    teardownSurface();
    if (to !== null) sendList(list, to);
    disarm();
    card.classList.add(LITE_CLASS);
  };
  lowResourceListeners.add(onLowResource);

  // ── input ──
  const onWheel = (e: WheelEvent) => {
    if (!on || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const d = wheelDeltaPx(e, list);
    if (d === 0) return;
    catchUp(); // else this goes on from where the list was, and the next frame takes it back
    const max = effMax();
    // nothing to scroll, or already at that end: the page scrolls on natively
    if (max <= 0 || (d < 0 && s.target <= 0.5) || (d > 0 && s.target >= max - 0.5)) {
      if (max > 0 && d < 0 && s.target > 0) {
        s.target = 0;
        if (reducedMotion()) s.pos = 0;
        kick();
      } else if (max > 0 && d > 0 && s.target < max) {
        s.target = max;
        if (reducedMotion()) s.pos = max;
        kick();
      }
      return;
    }
    e.preventDefault();
    const prevTarget = s.target;
    s.target = clampTo(prevTarget + d, max);
    s.vel = 0;
    if (reducedMotion()) s.pos = s.target;
    kick();
    const leftover = prevTarget + d - s.target;
    if (Math.abs(leftover) > 0.5) scrollPageFrom(list, leftover);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (!on || e.pointerType === 'mouse' || !e.isPrimary) return;
    s.vel = 0; // a touch stops a flick
    s.target = s.pos;
    press = { id: e.pointerId, y: e.clientY, last: e.clientY, t: e.timeStamp, from: s.pos, live: false };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    if (!press.live) {
      // a tap until it has moved: buttons in the rows still get their clicks
      if (Math.abs(e.clientY - press.y) < SLOP) return;
      press.live = true;
      press.y = e.clientY;
      press.last = e.clientY;
      press.t = e.timeStamp;
      press.from = s.pos;
      try {
        list.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
    }
    const dt = Math.max(1, e.timeStamp - press.t);
    const stepY = -(e.clientY - press.last);
    s.vel = 0.8 * (stepY / dt) + 0.2 * s.vel; // px per ms, smoothed
    press.last = e.clientY;
    press.t = e.timeStamp;
    const max = effMax();
    const next = clampTo(s.pos + stepY, max);
    const leftover = s.pos + stepY - next;
    s.pos = s.target = next;
    if (leftover !== 0) {
      s.vel = 0;
      scrollPageFrom(list, leftover);
    }
    kick();
  };
  const swallowClick = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    if (press.live) {
      if (e.timeStamp - press.t > 80) s.vel = 0; // held still before letting go: no flick
      // the drag isn't a click on whatever it started over
      list.addEventListener('click', swallowClick, { capture: true, once: true });
      setTimeout(() => list.removeEventListener('click', swallowClick, { capture: true }), 0);
    } else s.vel = 0;
    press = null;
    kick();
  };
  const onPointerCancel = (e: PointerEvent) => {
    if (press && e.pointerId === press.id) {
      press = null;
      kick();
    }
  };
  // a scroll this module didn't make (a row focused into view, rows removed, a test): followed in the same frame
  const onScroll = () => {
    // a field being typed in scrolled under an end, or out from under it
    if (surf && editable(document.activeElement)) onFocus();
    if (!on || Math.abs(list.scrollTop - mine) < 0.5) return;
    mine = list.scrollTop;
    s.pos = s.target = list.scrollTop;
    s.vel = 0;
    const e = ends();
    if (e && reducedMotion()) {
      amt.top = e.top;
      amt.bot = e.bot;
    }
    stale.top = stale.bot = true;
    draw();
    kick();
  };
  // typing in a field in the list under an end's glass: the picture can't show
  // what's typed — back to the CSS fade until it's left or out from under it. A
  // field clear of both ends (the Agenda's schedule card mid-day) keeps the glass.
  const typingUnderGlass = () => {
    const a = document.activeElement;
    if (!a || !list.contains(a) || !editable(a)) return false;
    const e = ends();
    if (!e) return false;
    const r = a.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    const stripLen = Math.min(MAX_LEN, list.clientHeight * MAX_SHARE);
    return (e.top > 0 && r.top < box.top + stripLen && r.bottom > box.top) || (e.bot > 0 && r.bottom > box.bottom - stripLen && r.top < box.bottom);
  };
  const onFocus = () => {
    if (!surf) return;
    if (typingUnderGlass()) turnOff();
    else ensure();
  };
  const onFocusOut = () => setTimeout(onFocus, 0);

  /** Nothing to scroll any more (a short list swapped in): the glass is gone at once, as the CSS one is. */
  const clear = () => {
    if (!on || (amt.top === 0 && amt.bot === 0)) return;
    amt.top = 0;
    amt.bot = 0;
    draw();
  };
  const resized: Measured = () => {
    if (!live) return null;
    ceiling = null;
    // During ScrollRows' height-swap animation, avoid reallocating canvases per frame;
    // still clear glass immediately if the new list is too short to scroll.
    if (card.dataset.swapping === '1') return scrollable() ? null : clear;
    if (!on) {
      ensure(short);
      return null;
    }
    const set = size();
    return () => {
      const was = sized;
      set();
      if (sized !== was) touched();
    };
  };
  let cancelResize = () => {};
  const onResize = () => {
    cancelResize = measuredNextFrame(resized);
  };
  const onSwapEnd = () => measured(resized);

  const onMutation = (records: MutationRecord[]) => {
    ceiling = null;
    let anyRowTouched = false;
    for (const r of records) {
      if (r.target === list && r.type === 'attributes') continue;
      const owner = directChild(list, r.target);
      if (owner) {
        const c = rowCache.get(owner);
        if (c) c.dirty = true;
      }
      for (const n of r.removedNodes) {
        if (n.parentNode === list) continue; // moved
        const gone = rowCache.delete(n as HTMLElement);
        if (gone) giveBack(gone.cv);
      }
      anyRowTouched = true;
    }
    if (anyRowTouched) {
      unsettled = true;
      changedAt = performance.now();
      dropTiles();
    }
    if (!on) return ensure();
    // gone before the new rows are seen
    if ((amt.top > 0 || amt.bot > 0) && !scrollable()) clear();
    if (anyRowTouched) touched();
    else kick();
  };

  // ── what is listened to while there is something to scroll ──
  let stops: (() => void)[] | null = null;
  const arm = () => {
    if (stops) return;
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(onMutation);
    mo?.observe(list, { childList: true, subtree: true, attributes: true, characterData: true });
    const onMovedNow = () => {
      const records = mo?.takeRecords() ?? [];
      if (records.length === 0) return;
      onMutation(records);
      if (on) draw();
    };
    const heard: [string, (e: never) => void, AddEventListenerOptions?][] = [
      ['wheel', onWheel, { passive: false }],
      ['pointerdown', onPointerDown],
      ['pointermove', onPointerMove],
      ['pointerup', onPointerUp],
      ['pointercancel', onPointerCancel],
      ['scroll', onScroll, { passive: true }],
      ['focusin', onFocus],
      ['focusout', onFocusOut],
      ['pointerover', touchedRow],
      ['pointerout', touchedRow],
      ['transitionrun', started],
      ['animationstart', started],
      [GLASS_NOW, onMovedNow],
    ];
    for (const [kind, fn, o] of heard) list.addEventListener(kind, fn as EventListener, o);
    iconReadyListeners.add(iconReady);
    stops = [
      watchSize(list, onResize),
      watchWindow(onResize),
      () => mo?.disconnect(),
      () => iconReadyListeners.delete(iconReady),
      () => heard.forEach(([kind, fn]) => list.removeEventListener(kind, fn as EventListener)),
    ];
  };
  const disarm = () => {
    if (!stops) return;
    turnOff();
    for (const stop of stops) stop();
    stops = null;
    // unwatched, its rows could change without anyone telling: nothing painted is good any more
    dropTiles();
    for (const row of rowCache.clear()) giveBack(row.cv);
  };

  /** The glass was there and only went because there was nothing to scroll: it eases back in. */
  let short = false;
  const onOverflow = (e: Event) => {
    const { overflows, by } = (e as CustomEvent<Overflow>).detail;
    if (overflows) {
      // (a card on its way to another height settles first: see `resized`)
      if (by === 'rows' || card.dataset.swapping !== '1') ensure(short);
      return;
    }
    short = short || on;
    clear();
    disarm();
  };
  list.addEventListener(OVERFLOW_EVENT, onOverflow);
  card.addEventListener('px-swap-end', onSwapEnd);

  const stopView = watchView(card, (e) => {
    if (e.isIntersecting === inView) return;
    inView = e.isIntersecting;
    clearTimeout(releaseTimer);
    releaseTimer = undefined;
    if (inView) return ensure();
    short = false;
    turnOff();
    if (surf) releaseTimer = setTimeout(release, RELEASE_MS);
  });
  if (!stopView) inView = true;

  // the web fonts were not all in: what was drawn without them is drawn again
  if (document.fonts && document.fonts.status !== 'loaded') {
    void document.fonts.ready.then(() => {
      if (!live) return;
      for (const row of rowCache.values()) row.dirty = true;
      dropTiles();
      touched();
    });
  }

  ensure();

  return () => {
    live = false;
    cancelResize();
    stopIcons();
    stopView?.();
    lowResourceListeners.delete(onLowResource);
    contextLostListeners.delete(onContextLost);
    list.removeEventListener(OVERFLOW_EVENT, onOverflow);
    card.removeEventListener('px-swap-end', onSwapEnd);
    card.classList.remove(LITE_CLASS);
    disarm();
    teardownSurface();
  };
}