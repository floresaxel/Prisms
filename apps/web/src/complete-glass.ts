/**
 * The glass a checked-off task leaves through (row-exit.ts `celebrate`).
 *
 * A flat pane of clear glass settles over the row while its check is still
 * filling, and — all at once — its rim refracts hard, the task warps upward
 * through it (the top more than the bottom, so it stretches up as it rises out
 * through the top edge), it softens a little and fades, and a thin line of light
 * runs along the rim. Nothing tilts or moves in depth: refraction, magnification,
 * light and blur only. Then the row closes. All of it takes `COMPLETE_TOTAL_MS`.
 *
 * It is drawn live in WebGL from a picture of the row, painted by hand from the
 * row's own layout (`paintRow`) so the glass starts exactly where the row is: at
 * `GLASS_AT` the glass has no effect yet, and the row's own content hands over
 * to it without a jump. The row's check is not in the picture — the real one
 * stays on top, still animating, and warps and fades along with the glass
 * (the same `glassState`, sampled into keyframes).
 *
 * No WebGL (or a context the browser refuses) is no glass: the check still
 * fills and the row still closes on the same timing.
 */
import { isLowResourceMode } from './glass-edges';
import { backdrop, Icons, isDark, paintTree } from './glass-paint';

/**
 * The timeline is written in "design ms" (0–500) and runs 25% faster: every
 * real time is `design × PACE`.
 */
export const PACE = 0.75;
const GLASS_AT = 30; // the glass starts here, while the check is still filling
const FORM_TO = 260; // it has eased in by here
const WARP_TO = 440; // the task has warped up and faded out by here
const END = 460; // the glass is gone by then
const CLOSE_AT = 320; // the row starts to close
const CLOSE_FOR = 180;

/** Real ms. */
export const COMPLETE_CLOSE_AT_MS = Math.round(CLOSE_AT * PACE);
export const COMPLETE_CLOSE_MS = Math.round(CLOSE_FOR * PACE);
export const COMPLETE_TOTAL_MS = COMPLETE_CLOSE_AT_MS + COMPLETE_CLOSE_MS;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const span = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const smooth = (x: number) => x * x * (3 - 2 * x);

export interface GlassState {
  /** How far the glass has formed, 0..1 (eases in: no step, no pop). */
  form: number;
  /** How far the task has warped up, as a share of the row's height. */
  mag: number;
  /** Softening, in px. */
  blur: number;
  /** The rim light. */
  light: number;
  /** What's left of the task. */
  alpha: number;
}

/** The whole glass effect as one function of design time, shared by the WebGL glass and the real check. */
export function glassState(t: number): GlassState {
  const x = span(t, GLASS_AT, WARP_TO);
  const form = smooth(span(t, GLASS_AT, FORM_TO));
  return {
    form,
    mag: 0.55 * Math.pow(x, 1.6), // the warp upward, gathering speed
    blur: 4 * x * x, // a little softening as it goes
    light: form * (0.75 + 0.45 * Math.sin(Math.PI * x)), // the rim light eases in, peaking midway
    alpha: 1 - Math.pow(x, 1.5), // fading the whole time
  };
}

// ─── the picture of the row ──────────────────────────────────────────────────

/** How far past the row the picture reaches, so what the rim pulls in from outside is the list, not black. */
const PAD = 24;
const CHECK = '.px-ckb';
const icons = new Icons();

/**
 * Paint `row` as it shows (less its check) onto a canvas PAD px larger all round
 * (glass-paint.ts): backgrounds and outlines, text where the browser laid it
 * out (clipped and ellipsised as it is), icons and images.
 */
export async function paintRow(row: HTMLElement, w: number, h: number, dpr: number): Promise<HTMLCanvasElement | null> {
  await icons.preload(row);
  const cv = document.createElement('canvas');
  cv.width = Math.round((w + PAD * 2) * dpr);
  cv.height = Math.round((h + PAD * 2) * dpr);
  const c = cv.getContext('2d');
  if (!c) return null;
  c.scale(dpr, dpr);
  c.fillStyle = backdrop(row);
  c.fillRect(0, 0, w + PAD * 2, h + PAD * 2);
  const o = row.getBoundingClientRect();
  paintTree(c, row, { ox: o.left + row.clientLeft - PAD, oy: o.top + row.clientTop - PAD, icons, skip: CHECK }); // the real check stays on top
  return cv;
}

// ─── the glass ───────────────────────────────────────────────────────────────

const VS = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
const FS = `
  precision highp float;
  uniform sampler2D uTex; uniform vec2 uTexSize; uniform float uPad;
  uniform vec2 uSize; uniform float uDpr;
  uniform float uForm; uniform float uMag; uniform float uBlur; uniform float uLight; uniform float uAlpha; uniform float uDark;
  const float BAND = 18.0;        // how far in from the rim the glass bends light, in px
  const float PULL = 15.0;        // how far it pulls what's under the rim inward, in px (mostly at the top and bottom)
  const float RAD = 8.0;          // corner radius
  const float SPLIT = 0.07;       // the colours separate this much more (red) or less (blue) at the rim: a hint, not a rainbow
  float sdBox(vec2 p){ vec2 c = uSize * 0.5; vec2 q = abs(p - c) - (c - RAD); return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - RAD; }
  vec3 tex(vec2 q){ return texture2D(uTex, vec2(uPad + q.x, uPad + uSize.y - q.y) / uTexSize).rgb; }
  // frosted: a small disc of samples around q (golden-angle spiral)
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
    vec2 p = gl_FragCoord.xy / uDpr;               // css px from the bottom-left; the glass is flat, so this is all there is
    float d = sdBox(p);
    float cover = clamp(0.5 - d, 0.0, 1.0);
    if (cover <= 0.0) { gl_FragColor = vec4(0.0); return; }
    vec2 e = vec2(0.5, 0.0);
    vec2 g = normalize(vec2(sdBox(p + e.xy) - sdBox(p - e.xy), sdBox(p + e.yx) - sdBox(p - e.yx)) + 1e-6);   // outward
    float u = clamp(-d / BAND, 0.0, 1.0);          // 0 at the rim, 1 once inside the band
    float rimness = (1.0 - u) * (1.0 - u);

    // the warp: everything is drawn upward, the top more than the bottom, so the task stretches up
    // as it rises out through the top edge. Nothing moves sideways.
    float sy = p.y / uSize.y;                      // 0 at the bottom, 1 at the top
    vec2 m = vec2(p.x, p.y - uMag * uSize.y * (0.2 + 0.8 * sy));
    // the rim refracts hard, strongest along the bottom (light along the top, where the task is
    // leaving, or it shows a doubled copy there), each colour a little differently
    float pull = PULL * rimness * uForm * (0.3 + 0.7 * max(-g.y, 0.0));
    vec2 center = m - g * pull;
    vec3 col = frost(center, uBlur);
    if (pull > 0.05) {
      vec3 c0 = tex(center);
      col.r += tex(m - g * pull * (1.0 + SPLIT)).r - c0.r;
      col.b += tex(m - g * pull * (1.0 - SPLIT)).b - c0.b;
    }

    // liquid glass: what's seen through it is a touch more vivid, and it's clear, not tinted
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, 1.0 + 0.3 * uForm);

    // light: a thin specular line along the rim, bright where it faces the light (top left) and again on
    // the opposite corner (bottom right); a soft glow just inside both; a faint sheen across the top
    vec2 L = normalize(vec2(-0.55, 0.85));
    float facing = clamp(dot(g, L), 0.0, 1.0), away = clamp(dot(g, -L), 0.0, 1.0);
    float line = exp(-pow((d + 0.9) / 0.75, 2.0));
    float glow = exp(d / 5.0);
    float light = uLight * (line * (0.3 + 0.7 * facing + 0.55 * away) + glow * (0.3 * facing * facing + 0.2 * away * away));
    float sheen = uForm * 0.07 * smoothstep(0.5, 1.0, sy) * u;
    float lift = uBlur / 7.0;                      // frosting lifts the glass a little toward white
    if (uDark > 0.5) {
      col += vec3(0.07) * lift + vec3(sheen);
      col += vec3(0.97, 0.98, 1.0) * light;
    } else {
      // on paper, white light needs an edge to show against: the rim refracts a little darker (neutral grey)
      col *= mix(vec3(1.0), vec3(0.88, 0.885, 0.9), rimness * uForm * 0.8);
      col = mix(col, vec3(0.98), 0.22 * lift);
      col = mix(col, vec3(1.0), clamp(light + sheen * 1.5, 0.0, 1.0));
    }
    col = min(col, vec3(1.0));
    float a = cover * uAlpha;
    gl_FragColor = vec4(col * a, a);
  }`;

export function webglAvailable(): boolean {
  return typeof WebGLRenderingContext !== 'undefined';
}

interface SharedRenderer {
  off: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  uTexSize: WebGLUniformLocation | null;
  uPad: WebGLUniformLocation | null;
  uSize: WebGLUniformLocation | null;
  uDpr: WebGLUniformLocation | null;
  uDark: WebGLUniformLocation | null;
  uForm: WebGLUniformLocation | null;
  uMag: WebGLUniformLocation | null;
  uBlur: WebGLUniformLocation | null;
  uLight: WebGLUniformLocation | null;
  uAlpha: WebGLUniformLocation | null;
  busy: boolean;
}

let shared: SharedRenderer | null = null;
let sharedFailed = false;

function getSharedRenderer(): SharedRenderer | null {
  if (shared) return shared;
  if (sharedFailed || !webglAvailable()) return null;
  const off = document.createElement('canvas');
  const gl = off.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) {
    sharedFailed = true;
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
    sharedFailed = true;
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
  off.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    shared = null;
  });
  const U = (n: string) => gl.getUniformLocation(prog, n);
  shared = {
    off,
    gl,
    uTexSize: U('uTexSize'),
    uPad: U('uPad'),
    uSize: U('uSize'),
    uDpr: U('uDpr'),
    uDark: U('uDark'),
    uForm: U('uForm'),
    uMag: U('uMag'),
    uBlur: U('uBlur'),
    uLight: U('uLight'),
    uAlpha: U('uAlpha'),
    busy: false,
  };
  return shared;
}

interface Glass {
  render(t: number): void;
  dispose(): void;
}

function makeGlass(row: HTMLElement, tex: HTMLCanvasElement, w: number, h: number, dpr: number): Glass | null {
  const r = getSharedRenderer();
  if (!r || r.busy) return null;
  const cw = Math.round(w * dpr);
  const ch = Math.round(h * dpr);
  const cv = document.createElement('canvas');
  cv.className = 'px-row-glass';
  cv.setAttribute('aria-hidden', 'true');
  cv.width = cw;
  cv.height = ch;
  cv.style.width = `${w}px`;
  cv.style.height = `${h}px`;
  cv.style.visibility = 'hidden';
  const ctx2d = cv.getContext('2d');
  if (!ctx2d) return null;

  r.busy = true;
  const { off, gl } = r;
  if (off.width !== cw || off.height !== ch) {
    off.width = cw;
    off.height = ch;
  }
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tex);
  gl.uniform2f(r.uTexSize, w + PAD * 2, h + PAD * 2);
  gl.uniform1f(r.uPad, PAD);
  gl.uniform2f(r.uSize, w, h);
  gl.uniform1f(r.uDpr, cw / w);
  gl.uniform1f(r.uDark, isDark(backdrop(row)) ? 1 : 0);
  gl.viewport(0, 0, cw, ch);
  row.appendChild(cv);

  // the row's own content (all but its check) gives way to the glass
  const parts = [...row.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== cv);
  const check = row.querySelector<HTMLElement>(CHECK);

  return {
    render(t) {
      const on = t >= GLASS_AT && t < END;
      cv.style.visibility = on ? 'visible' : 'hidden';
      for (const el of parts) el.style.visibility = t >= GLASS_AT ? 'hidden' : '';
      if (check) check.style.visibility = 'visible';
      if (!on) return;
      const s = glassState(t);
      gl.uniform1f(r.uForm, s.form);
      gl.uniform1f(r.uMag, s.mag);
      gl.uniform1f(r.uBlur, s.blur);
      gl.uniform1f(r.uLight, s.light);
      gl.uniform1f(r.uAlpha, s.alpha);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      ctx2d.clearRect(0, 0, cw, ch);
      ctx2d.drawImage(off, 0, 0, cw, ch);
    },
    dispose() {
      r.busy = false;
      cv.remove();
    },
  };
}

/** The real check warps up and fades exactly as the glass moves what's around it. */
function warpCheck(row: HTMLElement, h: number): void {
  const check = row.querySelector<HTMLElement>(CHECK);
  if (!check || !(h > 0)) return;
  const k = check.getBoundingClientRect();
  const top = row.getBoundingClientRect().top + row.clientTop;
  const sy = (h - (k.top + k.height / 2 - top)) / h; // where the check sits, 0 bottom .. 1 top
  const frames: Keyframe[] = [];
  for (let i = 0; i <= 12; i++) {
    const g = glassState(GLASS_AT + (WARP_TO - GLASS_AT) * (i / 12));
    frames.push({
      offset: i / 12,
      translate: `0 ${-(g.mag * h * (0.2 + 0.8 * sy)).toFixed(2)}px`,
      scale: `1 ${(1 / (1 - 0.8 * g.mag)).toFixed(3)}`,
      opacity: g.alpha,
    });
  }
  check.animate(frames, { duration: (WARP_TO - GLASS_AT) * PACE, delay: GLASS_AT * PACE, fill: 'both' });
}

/**
 * Run the glass over `row` (a completed task's ghost, already in place). The
 * clock starts now; if painting the picture takes a moment, the glass joins
 * the timeline where it has got to.
 */
export function runGlass(row: HTMLElement): void {
  if (!webglAvailable()) return;
  const start = performance.now();
  const w = row.clientWidth;
  const h = row.clientHeight;
  if (!(w > 0 && h > 0)) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  warpCheck(row, h);
  if (isLowResourceMode()) {
    for (const el of row.children) if (el instanceof HTMLElement && !el.matches(CHECK)) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: (WARP_TO - GLASS_AT) * PACE, fill: 'both' });
    return;
  }
  void paintRow(row, w, h, dpr).then((tex) => {
    if (!tex || !row.isConnected) return;
    const glass = makeGlass(row, tex, w, h, dpr);
    if (!glass) {
      // no glass after all: let the row's content fade with its check
      for (const el of row.children) if (el instanceof HTMLElement && !el.matches(CHECK)) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: (WARP_TO - GLASS_AT) * PACE, fill: 'both' });
      return;
    }
    const frame = (now: number) => {
      const t = (now - start) / PACE;
      if (!row.isConnected || t > END) {
        glass.dispose();
        return;
      }
      glass.render(t);
      requestAnimationFrame(frame);
    };
    glass.render((performance.now() - start) / PACE);
    requestAnimationFrame(frame);
  });
}
