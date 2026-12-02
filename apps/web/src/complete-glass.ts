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

function parseColor(c: string): [number, number, number, number] | null {
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
}
const visible = (c: string) => (parseColor(c)?.[3] ?? 0) > 0;

/** The colour the row actually sits on: its own background, else the nearest one behind it. */
function backdrop(el: Element): string {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor;
    if (visible(bg)) return bg;
  }
  return 'rgb(255, 255, 255)';
}

function radius(cs: CSSStyleDeclaration, w: number, h: number): number {
  return Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2);
}

/** An SVG icon as an image, its CSS (colour, stroke) written onto it so it draws as it shows. */
function svgImage(svg: SVGSVGElement, w: number, h: number): Promise<HTMLImageElement | null> {
  const cs = getComputedStyle(svg);
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(w));
  copy.setAttribute('height', String(h));
  copy.setAttribute('color', cs.color);
  copy.setAttribute('style', `color:${cs.color};stroke:${cs.stroke};fill:${cs.fill};stroke-width:${cs.strokeWidth}`);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  return img.decode().then(
    () => img,
    () => null,
  );
}

/**
 * Paint `row` as it shows (less its check) onto a canvas PAD px larger all round:
 * backgrounds and outlines, text where the browser laid it out (clipped and
 * ellipsised as it is), icons and images.
 */
export async function paintRow(row: HTMLElement, w: number, h: number, dpr: number): Promise<HTMLCanvasElement | null> {
  const cv = document.createElement('canvas');
  cv.width = Math.round((w + PAD * 2) * dpr);
  cv.height = Math.round((h + PAD * 2) * dpr);
  const c = cv.getContext('2d');
  if (!c) return null;
  c.scale(dpr, dpr);
  c.fillStyle = backdrop(row);
  c.fillRect(0, 0, w + PAD * 2, h + PAD * 2);

  const o = row.getBoundingClientRect();
  const ox = o.left + row.clientLeft - PAD;
  const oy = o.top + row.clientTop - PAD;
  const pending: Promise<void>[] = [];

  // what clips an element: the overlap of every ancestor (up to the row) that hides its overflow
  const clips = new Map<Element, DOMRect | null>();
  const clipOf = (el: Element): DOMRect | null => {
    if (el === row || !el.parentElement) return null;
    if (clips.has(el)) return clips.get(el)!;
    const outer = clipOf(el.parentElement);
    const cs = getComputedStyle(el);
    let r = outer;
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
      const b = el.getBoundingClientRect();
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
    c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if ('letterSpacing' in c) (c as unknown as { letterSpacing: string }).letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
    c.fillStyle = cs.color;
    c.globalAlpha = alpha;
    c.textBaseline = 'alphabetic';
    const m = c.measureText('Hg');
    const asc = m.fontBoundingBoxAscent;
    const desc = m.fontBoundingBoxDescent;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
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
            range.setStart(node, i);
            range.setEnd(node, i + word.length);
            const r = range.getClientRects()[0];
            if (r) at(word, r);
          }
          i += word.length;
        }
      });
    }
    c.globalAlpha = 1;
  };

  const walk = (el: Element, alpha: number) => {
    if (el !== row && el.matches(CHECK)) return; // the real check stays on top
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    const op = parseFloat(cs.opacity);
    const a = alpha * (Number.isNaN(op) ? 1 : op);
    if (a <= 0) return;
    const shown = cs.visibility !== 'hidden';
    if (el !== row && shown) {
      const b = el.getBoundingClientRect();
      const x = b.left - ox;
      const y = b.top - oy;
      if (b.width > 0 && b.height > 0) {
        if (el instanceof SVGSVGElement) {
          pending.push(
            svgImage(el, b.width, b.height).then((img) => {
              if (img) withClip(el, () => { c.globalAlpha = a; c.drawImage(img, x, y, b.width, b.height); c.globalAlpha = 1; });
            }),
          );
          return;
        }
        if (el instanceof HTMLImageElement) {
          if (el.complete && el.naturalWidth) withClip(el, () => { c.globalAlpha = a; c.drawImage(el, x, y, b.width, b.height); c.globalAlpha = 1; });
          return;
        }
        const r = radius(cs, b.width, b.height);
        withClip(el, () => {
          c.globalAlpha = a;
          if (visible(cs.backgroundColor)) {
            c.fillStyle = cs.backgroundColor;
            c.beginPath();
            c.roundRect(x, y, b.width, b.height, r);
            c.fill();
          }
          const bw = parseFloat(cs.borderTopWidth) || 0;
          const even = ['Right', 'Bottom', 'Left'].every((s) => (parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) || 0) === bw);
          if (bw > 0 && even && cs.borderTopStyle !== 'none' && visible(cs.borderTopColor)) {
            c.strokeStyle = cs.borderTopColor;
            c.lineWidth = bw;
            c.beginPath();
            c.roundRect(x + bw / 2, y + bw / 2, b.width - bw, b.height - bw, Math.max(0, r - bw / 2));
            c.stroke();
          }
          c.globalAlpha = 1;
        });
      }
    }
    for (const child of el.childNodes) {
      if (child instanceof Text) {
        if (shown) text(child, el, cs, a);
      } else if (child instanceof Element) walk(child, a);
    }
  };
  walk(row, 1);
  await Promise.all(pending);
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
    for (int i = 0; i < 16; i++) {
      float fi = float(i) + 0.5;
      float a = fi * 2.39996;
      s += tex(q + vec2(cos(a), sin(a)) * r * sqrt(fi / 16.0));
    }
    return s / 16.0;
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
    vec3 col = vec3(
      frost(m - g * pull * (1.0 + SPLIT), uBlur).r,
      frost(m - g * pull, uBlur).g,
      frost(m - g * pull * (1.0 - SPLIT), uBlur).b);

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

function isDark(bg: string): boolean {
  const c = parseColor(bg);
  if (!c) return false;
  return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 < 0.45;
}

interface Glass {
  render(t: number): void;
  dispose(): void;
}

function makeGlass(row: HTMLElement, tex: HTMLCanvasElement, w: number, h: number, dpr: number): Glass | null {
  const cv = document.createElement('canvas');
  cv.className = 'px-row-glass';
  cv.setAttribute('aria-hidden', 'true');
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = `${w}px`;
  cv.style.height = `${h}px`;
  cv.style.visibility = 'hidden';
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
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const U = (n: string) => gl.getUniformLocation(prog, n);
  const uForm = U('uForm');
  const uMag = U('uMag');
  const uBlur = U('uBlur');
  const uLight = U('uLight');
  const uAlpha = U('uAlpha');
  gl.uniform2f(U('uTexSize'), w + PAD * 2, h + PAD * 2);
  gl.uniform1f(U('uPad'), PAD);
  gl.uniform2f(U('uSize'), w, h);
  gl.uniform1f(U('uDpr'), cv.width / w);
  gl.uniform1f(U('uDark'), isDark(backdrop(row)) ? 1 : 0);
  gl.viewport(0, 0, cv.width, cv.height);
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
      gl.uniform1f(uForm, s.form);
      gl.uniform1f(uMag, s.mag);
      gl.uniform1f(uBlur, s.blur);
      gl.uniform1f(uLight, s.light);
      gl.uniform1f(uAlpha, s.alpha);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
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
      filter: `blur(${(g.blur * 0.5).toFixed(2)}px)`,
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
