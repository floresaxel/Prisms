/**
 * A slab of glass with rounded edges, as a displacement map for feDisplacementMap:
 * through the flat middle what is behind shows as it is; across the bevel at the
 * rim it is pulled in from further inside, more the nearer the edge, so the
 * page behind bends round the rim like it does through a real pane.
 *
 * Channels (feDisplacementMap, xChannelSelector R / yChannelSelector G): 128 is
 * no shift, 255 / 0 the most each way (the filter's scale / 2 px).
 */

/** Signed distance from (x, y) to a w × h rounded rectangle's edge (negative inside), corner radius r. */
export function roundedRectSdf(x: number, y: number, w: number, h: number, r: number): number {
  const qx = Math.abs(x - w / 2) - (w / 2 - r);
  const qy = Math.abs(y - h / 2) - (h / 2 - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/** How far in the bevel pulls, 0..1, at depth `t` across it (0 at the rim, 1 where the flat starts): steep right at the rim, flat soon inside. */
export function bevelPull(t: number): number {
  const k = 1 - Math.min(1, Math.max(0, t));
  return k * k * k;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
/** One pixel of a map, its shift in red and green, as the 32 bits it is stored in. */
const pixel = (r: number, g: number): number => (LITTLE_ENDIAN ? (255 << 24) | (128 << 16) | (g << 8) | r : (r << 24) | (g << 16) | (128 << 8) | 255) >>> 0;
const byte = (v: number): number => Math.min(255, Math.max(0, Math.round(v)));

/**
 * The map as RGBA, row by row (w × h, one byte per channel). `bevel` is how wide
 * the rim's bend is (px). Each pixel's shift points inwards along the edge's
 * normal: the glass samples from nearer the middle.
 *
 * The same bytes `shapeRefractionMap` gives for the same rectangle, from far fewer
 * sums: one corner is worked out and mirrored to the others, one line across the
 * rim is run along each straight side, and the flat middle is filled in one go.
 */
export function refractionMap(w: number, h: number, radius: number, bevel: number): Uint8ClampedArray<ArrayBuffer> {
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const r = Math.max(0, Math.min(radius, W / 2, H / 2));
  const out = new Uint8ClampedArray(W * H * 4);
  const u = new Uint32Array(out.buffer);
  u.fill(pixel(128, 128));
  const sdf = (x: number, y: number) => roundedRectSdf(x, y, W, H, r);
  // this many px in from an edge a pixel no longer feels it: the corner's curve,
  // the bevel, and the half pixel the slope is read over
  const reach = Math.ceil(bevel + r) + 2;
  const cw = Math.min(reach, Math.ceil(W / 2));
  const ch = Math.min(reach, Math.ceil(H / 2));
  let dx = 0;
  let dy = 0;
  const at = (x: number, y: number) => {
    const px = x + 0.5;
    const py = y + 0.5;
    const d = sdf(px, py);
    dx = 0;
    dy = 0;
    const pull = d < 0 ? bevelPull(-d / bevel) : 1;
    if (pull <= 0) return;
    const gx = sdf(px + 0.5, py) - sdf(px - 0.5, py);
    const gy = sdf(px, py + 0.5) - sdf(px, py - 0.5);
    const len = Math.hypot(gx, gy) || 1;
    dx = (-gx / len) * pull;
    dy = (-gy / len) * pull;
  };
  // (each mirrored value is rounded on its own: Math.round takes a tie upwards, so 256 - v would be one off)
  const near = (v: number) => byte(128 + v * 127);
  const far = (v: number) => byte(128 - v * 127);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      at(x, y);
      const x2 = W - 1 - x;
      const y2 = H - 1 - y;
      const left = near(dx);
      const top = near(dy);
      const right = x2 === x ? left : far(dx);
      const bottom = y2 === y ? top : far(dy);
      u[y * W + x] = pixel(left, top);
      u[y * W + x2] = pixel(right, top);
      u[y2 * W + x] = pixel(left, bottom);
      u[y2 * W + x2] = pixel(right, bottom);
    }
  }
  if (W > 2 * cw) {
    for (let y = 0; y < ch; y++) {
      at(cw, y);
      const y2 = H - 1 - y;
      u.fill(pixel(near(dx), near(dy)), y * W + cw, y * W + W - cw);
      if (y2 !== y) u.fill(pixel(near(dx), far(dy)), y2 * W + cw, y2 * W + W - cw);
    }
  }
  if (H > 2 * ch) {
    for (let x = 0; x < cw; x++) {
      at(x, ch);
      const x2 = W - 1 - x;
      const left = pixel(near(dx), near(dy));
      const right = pixel(far(dx), near(dy));
      for (let y = ch; y < H - ch; y++) {
        u[y * W + x] = left;
        if (x2 !== x) u[y * W + x2] = right;
      }
    }
  }
  return out;
}

/**
 * The same bend for any shape (a pentagon): `sdf` is the signed distance to its edge, negative
 * inside, in the map's pixels; `flat` may say where the glass is flat for sure (skipped).
 * Outside the shape the map pulls fully inwards, so a soft clip edge never shows the page doubled.
 */
export function shapeRefractionMap(w: number, h: number, sdf: (x: number, y: number) => number, bevel: number, flat?: (x: number, y: number) => boolean): Uint8ClampedArray<ArrayBuffer> {
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const i = (y * W + x) * 4;
      out[i + 2] = 128;
      out[i + 3] = 255;
      if (flat?.(px, py)) {
        out[i] = 128;
        out[i + 1] = 128;
        continue;
      }
      const d = sdf(px, py);
      let dx = 0;
      let dy = 0;
      const pull = d < 0 ? bevelPull(-d / bevel) : 1;
      if (pull > 0) {
        // the outward normal: the distance's slope
        const gx = sdf(px + 0.5, py) - sdf(px - 0.5, py);
        const gy = sdf(px, py + 0.5) - sdf(px, py - 0.5);
        const len = Math.hypot(gx, gy) || 1;
        dx = (-gx / len) * pull;
        dy = (-gy / len) * pull;
      }
      out[i] = Math.round(128 + dx * 127);
      out[i + 1] = Math.round(128 + dy * 127);
    }
  }
  return out;
}