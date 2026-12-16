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

/**
 * The map as RGBA, row by row (w × h, one byte per channel). `bevel` is how wide
 * the rim's bend is (px). Each pixel's shift points inwards along the edge's
 * normal: the glass samples from nearer the middle.
 */
export function refractionMap(w: number, h: number, radius: number, bevel: number): Uint8ClampedArray<ArrayBuffer> {
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const r = Math.max(0, Math.min(radius, W / 2, H / 2));
  // past the bevel from every edge (and its corner's curve) the glass is flat: no shift
  const flat = bevel + r;
  return shapeRefractionMap(W, H, (px, py) => roundedRectSdf(px, py, W, H, r), bevel, (px, py) => px > flat && px < W - flat && py > flat && py < H - flat);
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