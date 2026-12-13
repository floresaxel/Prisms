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
import { scrollPageFrom, wheelDeltaPx } from './scroll-handoff';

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

export const GLASS_CLASS = 'px-rows--glass';
export const LITE_CLASS = 'px-rows--lite';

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
  const float MAG = 0.2;      // magnification: how far in the edge samples from, as a share of the strip (about 1.7x at the edge)
  const float RIM = 6.0;      // the rim: the last few px, where it refracts harder
  const float PULL = 3.0;     // how much harder, in px
  const float SPLIT = 0.05;   // colours separate this much at the rim: a hint, not a rainbow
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
    vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;   // css px from the top-left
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

interface Gl {
  cv: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  u: Record<'uTexSize' | 'uPad' | 'uBotFrom' | 'uBotAt' | 'uSize' | 'uDpr' | 'uLen' | 'uTop' | 'uBot' | 'uDark' | 'uSurf' | 'uOp', WebGLUniformLocation | null>;
}

function makeGl(): Gl | null {
  const cv = document.createElement('canvas');
  cv.className = 'px-rows-glass';
  cv.setAttribute('aria-hidden', 'true');
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return null;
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
    return null;
  }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const U = (n: string) => gl.getUniformLocation(prog, n);
  return {
    cv,
    gl,
    u: {
      uTexSize: U('uTexSize'),
      uPad: U('uPad'),
      uBotFrom: U('uBotFrom'),
      uBotAt: U('uBotAt'),
      uSize: U('uSize'),
      uDpr: U('uDpr'),
      uLen: U('uLen'),
      uTop: U('uTop'),
      uBot: U('uBot'),
      uDark: U('uDark'),
      uSurf: U('uSurf'),
      uOp: U('uOp'),
    },
  };
}

const smooth = (x: number) => x * x * (3 - 2 * x);
const editable = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

interface CachedRow {
  cv: HTMLCanvasElement;
  w: number;
  h: number;
  dpr: number;
  bg: string;
  dirty: boolean;
}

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

/**
 * Give `list` (the scroller inside `card`) glass ends. Does nothing without
 * WebGL; sets nothing up until the list first has something to scroll. Returns
 * what takes it all down again. Falls back to a lightweight CSS fade + native
 * compositor scrolling (`LITE_CLASS`) on constrained hardware or sustained
 * frame drops.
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

  const icons = new Icons();
  let g: Gl | null = null;
  let failed = false;
  let on = false; // glass mode: the list scrolls itself and the glass is drawn
  let inView = typeof IntersectionObserver === 'undefined';
  let pic: HTMLCanvasElement | null = null;
  let pc: CanvasRenderingContext2D | null = null;
  let texAllocated = false;
  let texW = 0;
  let texH = 0;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let len = MAX_LEN;

  const s: ScrollState = { pos: list.scrollTop, target: list.scrollTop, vel: 0 };
  /** The scrollTop this module last set: a scroll anywhere else is someone else's. */
  let mine = list.scrollTop;
  const amt = { top: 0, bot: 0 };
  const stale = { top: true, bot: true }; // each end's part of the picture is out of date
  let drawn = false; // something is on the canvas
  let raf = 0;
  let last = 0;
  let animating = false;
  let slowFrames = 0;
  let cachedBg = '';
  let cachedDark = false;
  let cachedSurf: [number, number, number, number] = [255, 255, 255, 1];
  const rowCache = new WeakMap<HTMLElement, CachedRow>();

  const maxPos = () => Math.max(0, list.scrollHeight - list.clientHeight);
  /** Browser-clamped bottom ceiling (handles subpixel rounding on 125%/150% DPI). */
  let ceiling: number | null = null;
  const effMax = () => (ceiling === null ? maxPos() : Math.min(maxPos(), ceiling));
  const scrollable = () => list.scrollHeight - list.clientHeight > 1;
  const refreshSurface = () => {
    cachedBg = backdrop(list);
    cachedDark = isDark(cachedBg);
    cachedSurf = parseColor(cachedBg) ?? [255, 255, 255, 1];
  };

  // ── sizes (only when they change: the card growing around the list is no reason to repaint) ──
  let sized = '';
  const size = () => {
    if (!g) return;
    const { cv, gl, u } = g;
    const left = `${list.offsetLeft + list.clientLeft}px`;
    const top = `${list.offsetTop + list.clientTop}px`;
    if (cv.style.left !== left) cv.style.left = left;
    if (cv.style.top !== top) cv.style.top = top;
    const d = Math.min(window.devicePixelRatio || 1, 2);
    const key = `${list.clientWidth}x${list.clientHeight}@${d}`;
    if (key === sized) return;
    sized = key;
    dpr = d;
    W = list.clientWidth;
    H = list.clientHeight;
    if (!(W > 0 && H > 0)) return;
    const cw = Math.round(W * dpr);
    const ch = Math.round(H * dpr);
    if (cv.width !== cw || cv.height !== ch) {
      cv.width = cw;
      cv.height = ch;
    }
    cv.style.width = `${W}px`;
    cv.style.height = `${H}px`;
    len = Math.min(MAX_LEN, Math.round(H * MAX_SHARE));
    gl.viewport(0, 0, cw, ch);
    const part = len + REACH + PAD;
    gl.uniform2f(u.uTexSize, W, part * 2);
    gl.uniform1f(u.uPad, PAD);
    gl.uniform1f(u.uBotFrom, H - len - REACH);
    gl.uniform1f(u.uBotAt, part);
    gl.uniform2f(u.uSize, W, H);
    gl.uniform1f(u.uDpr, cw / W);
    gl.uniform1f(u.uLen, len);
    refreshSurface();
    texAllocated = false;
    stale.top = stale.bot = true;
  };

  /** Where the list's box starts on the page (client px). */
  const origin = () => {
    const o = list.getBoundingClientRect();
    return { x: o.left + list.clientLeft, y: o.top + list.clientTop };
  };

  /** Paint a single cached row (rendering it on demand if missing/dirty) onto `c`. */
  const drawCachedRow = (c: CanvasRenderingContext2D, row: HTMLElement, at: number, scrollOriginY: number, bg: string): boolean => {
    const rw = row.offsetWidth;
    const rh = row.offsetHeight;
    if (rw <= 0 || rh <= 0) return true;
    let entry = rowCache.get(row);
    const cw = Math.ceil(rw * dpr);
    const ch = Math.ceil(rh * dpr);
    if (!entry || entry.dirty || entry.w !== rw || entry.h !== rh || entry.dpr !== dpr || entry.bg !== bg) {
      const cv = entry?.cv ?? document.createElement('canvas');
      if (cv.width !== cw || cv.height !== ch) {
        cv.width = cw;
        cv.height = ch;
      }
      const rc = cv.getContext('2d');
      if (!rc) return false;
      rc.setTransform(dpr, 0, 0, dpr, 0, 0);
      rc.fillStyle = bg;
      rc.fillRect(0, 0, rw, rh);
      const rb = row.getBoundingClientRect();
      // Paint row's own background/border + children using paintTree rooted at row's parent?
      // paintTree skips root's own box, so paint row box + children by offsetting from list origin for that row only,
      // or paint row's box via a direct call: simplest & exact is paintTree(rc, row, { ... }) after filling row's own border/bg,
      // wait: paintTree skips root's own box! Passing `list` with a single-row band is fast ONLY for that 1 row, or even better:
      // paint `row` into `cv` by setting `ox: rb.left, oy: rb.top` and drawing row's own box + children.
      // Let's draw `paintTree` with `list` only when needed? No — `paintTree(rc, list, { ox: rb.left, oy: rb.top, bands: [{ top: rb.top, bottom: rb.bottom }], ... })`
      // still iterates siblings to check `b && !inBands(b)`! To avoid that, pass `row`? Wait: `row` has border-bottom and background.
      // Let's check: if `row.parentElement === list`, we can draw row's box & children if we paint `row` with rootOpacity: true?
      // No, `paintTree` skips `b` when `el === root`. That's why we can check if `paintRow` is easy — or we can simply pass `row` AND draw row's own border/bg first:
      const rcs = getComputedStyle(row);
      const rowOp = parseFloat(rcs.opacity);
      const rad = Math.min(parseFloat(rcs.borderTopLeftRadius) || 0, rw / 2, rh / 2);
      rc.globalAlpha = Number.isNaN(rowOp) ? 1 : rowOp;
      if (rcs.backgroundColor && rcs.backgroundColor !== 'rgba(0, 0, 0, 0)' && rcs.backgroundColor !== 'transparent') {
        rc.fillStyle = rcs.backgroundColor;
        rc.beginPath();
        rc.roundRect(0, 0, rw, rh, rad);
        rc.fill();
      }
      const bw = rcs.borderBottomStyle === 'none' ? 0 : parseFloat(rcs.borderBottomWidth) || 0;
      if (bw > 0 && rcs.borderBottomColor) {
        rc.fillStyle = rcs.borderBottomColor;
        rc.fillRect(0, rh - bw, rw, bw);
      }
      rc.globalAlpha = 1;
      paintTree(rc, row, { ox: rb.left, oy: rb.top, icons, rootOpacity: true });
      entry = { cv, w: rw, h: rh, dpr, bg, dirty: false };
      rowCache.set(row, entry);
    }
    const dx = rowLeft(list, row) - list.clientLeft;
    const dy = at + (rowTop(list, row) - scrollOriginY);
    c.drawImage(entry.cv, dx, dy, rw, rh);
    return true;
  };

  /**
   * The picture: only what the glass shows, the rows at each end as they sit right
   * now. Two parts, one above the other: the top end (from PAD above the list to
   * REACH past its strip), then the bottom end (from REACH before its strip to PAD
   * below the list); the shader reads each from its own part. Only the parts asked
   * for are repainted.
   */
  const paint = (top: boolean, bot: boolean) => {
    if (!g || !(W > 0 && H > 0)) return;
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
      texAllocated = false;
      top = bot = true;
    }
    if (!cachedBg) refreshSurface();
    const bg = cachedBg;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);

    const children = list.children;
    const scrollY = list.scrollTop;
    let fallbackOrigin: { x: number; y: number } | null = null;
    const paintPart = (at: number, contentFrom: number) => {
      c.save();
      c.beginPath();
      c.rect(0, at, W, part);
      c.clip();
      c.fillStyle = bg;
      c.fillRect(0, at, W, part);
      const contentTo = contentFrom + part;
      // Fast per-row blit when children are standard block rows without CSS animations running on them
      if (!animating && children.length > 0) {
        let idx = firstOverlappingChild(list, children, contentFrom);
        let ok = true;
        for (; idx < children.length; idx++) {
          const child = children[idx] as HTMLElement;
          if (rowTop(list, child) > contentTo) break;
          if (!drawCachedRow(c, child, at, contentFrom, bg)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          c.restore();
          return;
        }
      }
      if (!fallbackOrigin) fallbackOrigin = origin();
      const clientFrom = fallbackOrigin.y + (contentFrom - scrollY);
      paintTree(c, list, {
        ox: fallbackOrigin.x,
        oy: clientFrom - at,
        icons,
        rootOpacity: false,
        bands: [{ top: clientFrom, bottom: clientFrom + part }],
      });
      c.restore();
    };
    if (top) paintPart(0, scrollY - PAD);
    if (bot) paintPart(part, scrollY + H - len - REACH);
    const { gl, u } = g;
    if (!texAllocated || texW !== pw || texH !== ph) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pic);
      texAllocated = true;
      texW = pw;
      texH = ph;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, pic);
    }
    const sc = cachedSurf;
    gl.uniform3f(u.uSurf, sc[0] / 255, sc[1] / 255, sc[2] / 255);
    gl.uniform1f(u.uDark, cachedDark ? 1 : 0);
    if (top) stale.top = false;
    if (bot) stale.bot = false;
  };

  const draw = () => {
    if (!g || !on) return;
    const { cv, gl, u } = g;
    const top = smooth(amt.top);
    const bot = smooth(amt.bot);
    // how much of each end's glass is drawn right now (for the tests: a canvas can't be read back)
    const dt = String(Math.round(top * 1000) / 1000);
    const db = String(Math.round(bot * 1000) / 1000);
    if (cv.dataset.top !== dt) cv.dataset.top = dt;
    if (cv.dataset.bot !== db) cv.dataset.bot = db;
    if (top < 0.001 && bot < 0.001) {
      if (drawn) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        drawn = false;
      }
      return;
    }
    const pt = top >= 0.001 && stale.top;
    const pb = bot >= 0.001 && stale.bot;
    if (pt || pb) paint(pt, pb);
    gl.uniform1f(u.uTop, top);
    gl.uniform1f(u.uBot, bot);
    const op = animating ? parseFloat(getComputedStyle(list).opacity) : 1;
    gl.uniform1f(u.uOp, Number.isNaN(op) ? 1 : op);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // drawn only over the ends: the middle of the list is left alone, at no cost
    const strip = Math.min(cv.height, Math.ceil((len * cv.height) / H) + 1);
    gl.enable(gl.SCISSOR_TEST);
    if (top >= 0.001) {
      gl.scissor(0, cv.height - strip, cv.width, strip);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (bot >= 0.001) {
      gl.scissor(0, 0, cv.width, strip);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
    drawn = true;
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
    if (!press?.live && Math.abs(list.scrollTop - mine) >= 0.5) {
      mine = list.scrollTop;
      s.pos = s.target = mine;
      s.vel = 0;
      stale.top = stale.bot = true;
    }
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

    // rows animating (opening, closing, sliding up, a hover easing in) are painted as they go —
    // repainting only the end they are in. One that never ends (the Agenda's pulsing now
    // mark) keeps the loop awake only while it is under an end: anywhere else the glass
    // has nothing to repaint, and following it would run this loop every frame forever.
    if (animating && (amt.top > 0 || amt.bot > 0)) {
      const o = origin();
      let anyRunning = false;
      for (const a of list.getAnimations?.({ subtree: true }) ?? []) {
        if (a.playState !== 'running') continue;
        anyRunning = true;
        const forever = a.effect?.getComputedTiming().iterations === Infinity;
        const el = (a.effect as KeyframeEffect | null)?.target;
        if (el === list) {
          // the list fading as a whole: the shader fades the picture with it (uOp)
          if (!forever) moving = true;
          continue;
        }
        if (el instanceof Element) {
          const row = directChild(list, el);
          if (row) {
            const cached = rowCache.get(row);
            if (cached) cached.dirty = true;
          }
        }
        const b = el?.getBoundingClientRect();
        const top = !b || (b.bottom >= o.y - PAD && b.top <= o.y + len + REACH);
        const bot = !b || (b.bottom >= o.y + H - len - REACH && b.top <= o.y + H + PAD);
        if (top) stale.top = true;
        if (bot) stale.bot = true;
        if (!forever || top || bot) moving = true;
      }
      if (!anyRunning) animating = false;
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

    if (moving) kick();
    else last = 0;
  };
  const kick = () => {
    if (on && !raf) raf = requestAnimationFrame(frame);
  };
  const touched = () => {
    stale.top = stale.bot = true;
    kick();
  };
  const touchedRow = (e: Event) => {
    const row = directChild(list, e.target as Node | null);
    if (!row) return;
    const cached = rowCache.get(row);
    if (cached) cached.dirty = true;
    const topPos = rowTop(list, row) - list.scrollTop;
    const botPos = topPos + row.offsetHeight;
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
  // something in the list starts moving: followed frame by frame (the list itself fading needs no repaint)
  const started = (e: Event) => {
    animating = true;
    if (e.target === list) kick();
    else touched();
  };

  // ── modes ──
  const setMode = (glass: boolean) => {
    if (!g || glass === on) return;
    on = glass;
    card.classList.toggle(GLASS_CLASS, glass);
    g.cv.style.display = glass ? '' : 'none';
    if (glass) {
      s.pos = s.target = mine = list.scrollTop;
      s.vel = 0;
      const e = ends();
      amt.top = e?.top ?? 0;
      amt.bot = e?.bot ?? 0;
      size();
      stale.top = stale.bot = true;
      draw();
      kick();
    } else {
      s.vel = 0;
      press = null;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }
  };
  const lost = (ev: Event) => {
    ev.preventDefault();
    teardownGl();
    failed = true;
  };
  const teardownGl = () => {
    if (!g) return;
    setMode(false);
    g.cv.removeEventListener('webglcontextlost', lost);
    g.gl.getExtension('WEBGL_lose_context')?.loseContext();
    g.cv.remove();
    g = null;
    texAllocated = false;
    sized = '';
  };
  /** The first time there's something to scroll (and the card is near the viewport): the glass, if WebGL will have it. */
  const ensure = () => {
    if (g || failed || !inView || isLowResourceMode() || !scrollable()) return;
    g = makeGl();
    if (!g) {
      failed = true;
      return;
    }
    g.cv.addEventListener('webglcontextlost', lost);
    card.appendChild(g.cv);
    void icons.preload(list).then(touched);
    if (!typingUnderGlass()) setMode(true);
  };
  icons.onReady = touched;

  const onLowResource = () => {
    teardownGl();
    card.classList.add(LITE_CLASS);
  };
  lowResourceListeners.add(onLowResource);

  // ── input ──
  const onWheel = (e: WheelEvent) => {
    if (!on || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const d = wheelDeltaPx(e, list);
    if (d === 0) return;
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
    if (g && editable(document.activeElement)) onFocus();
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
    const len = Math.min(MAX_LEN, list.clientHeight * MAX_SHARE);
    return (e.top > 0 && r.top < box.top + len && r.bottom > box.top) || (e.bot > 0 && r.bottom > box.bottom - len && r.top < box.bottom);
  };
  const onFocus = () => {
    if (g) setMode(!typingUnderGlass());
  };
  const onFocusOut = () => setTimeout(onFocus, 0);

  const onResize = () => {
    ceiling = null;
    ensure();
    const was = sized;
    size();
    if (sized !== was) touched();
  };
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
  ro?.observe(list);
  ro?.observe(card);
  const io =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(
          (entries) => {
            const visible = entries[entries.length - 1]?.isIntersecting ?? true;
            if (visible === inView) return;
            inView = visible;
            if (visible) ensure();
            else teardownGl();
          },
          { rootMargin: '120px 0px' },
        );
  io?.observe(card);
  const mo =
    typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver((records) => {
          ceiling = null;
          ensure();
          // nothing to scroll any more (a short list swapped in): gone before the new rows are seen
          if (on && !scrollable() && (amt.top > 0 || amt.bot > 0)) {
            amt.top = 0;
            amt.bot = 0;
            draw();
          }
          let anyRowTouched = false;
          for (const r of records) {
            if (r.target === list && r.type === 'attributes') continue;
            const owner = directChild(list, r.target);
            if (owner) {
              const c = rowCache.get(owner);
              if (c) c.dirty = true;
            }
            anyRowTouched = true;
          }
          if (anyRowTouched) touched();
          else kick();
        });
  mo?.observe(list, { childList: true, subtree: true, attributes: true, characterData: true });

  list.addEventListener('wheel', onWheel, { passive: false });
  list.addEventListener('pointerdown', onPointerDown);
  list.addEventListener('pointermove', onPointerMove);
  list.addEventListener('pointerup', onPointerUp);
  list.addEventListener('pointercancel', onPointerCancel);
  list.addEventListener('scroll', onScroll, { passive: true });
  list.addEventListener('focusin', onFocus);
  list.addEventListener('focusout', onFocusOut);
  list.addEventListener('pointerover', touchedRow);
  list.addEventListener('pointerout', touchedRow);
  list.addEventListener('transitionrun', started);
  list.addEventListener('animationstart', started);
  window.addEventListener('resize', onResize, { passive: true });
  let live = true;
  void document.fonts?.ready.then(() => {
    if (live) touched();
  });

  ensure();

  return () => {
    live = false;
    lowResourceListeners.delete(onLowResource);
    card.classList.remove(LITE_CLASS);
    ro?.disconnect();
    io?.disconnect();
    mo?.disconnect();
    list.removeEventListener('wheel', onWheel);
    list.removeEventListener('pointerdown', onPointerDown);
    list.removeEventListener('pointermove', onPointerMove);
    list.removeEventListener('pointerup', onPointerUp);
    list.removeEventListener('pointercancel', onPointerCancel);
    list.removeEventListener('scroll', onScroll);
    list.removeEventListener('focusin', onFocus);
    list.removeEventListener('focusout', onFocusOut);
    list.removeEventListener('pointerover', touchedRow);
    list.removeEventListener('pointerout', touchedRow);
    list.removeEventListener('transitionrun', started);
    list.removeEventListener('animationstart', started);
    window.removeEventListener('resize', onResize);
    icons.onReady = null;
    teardownGl();
  };
}
