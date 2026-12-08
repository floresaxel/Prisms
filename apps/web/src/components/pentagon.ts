/**
 * Regular-pentagon geometry shared by the small marks (project pentagons, the
 * vision mark). A pentagon of circumradius 1, point up, centred on the origin; its
 * bounding box is 1.902 wide by 1.809 tall.
 */
export const PENTAGON_VERTICES: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [0.951057, -0.309017],
  [0.587785, 0.809017],
  [-0.587785, 0.809017],
  [-0.951057, -0.309017],
];

/** Inradius ÷ circumradius (cos 36°): centre to mid-side, for a circumradius of 1. */
export const PENTAGON_INRADIUS = 0.809017;

/** Bounding box ÷ circumradius. */
export const PENTAGON_WIDTH = 1.902113;
export const PENTAGON_HEIGHT = 1.809017;

/** One closed subpath: the pentagon of circumradius `r`, centred on the origin. */
export function pentagonRing(r: number): string {
  return `M${PENTAGON_VERTICES.map(([x, y]) => `${(x * r).toFixed(4)} ${(y * r).toFixed(4)}`).join('L')}Z`;
}

/**
 * The circumradius of the pentagon whose sides sit `d` further out than those of a
 * pentagon of circumradius `r` (an offset path: same centre, every side moved by d).
 */
export function offsetRadius(r: number, d: number): number {
  return r + d / PENTAGON_INRADIUS;
}

/**
 * A closed SVG path for a regular point-up pentagon with rounded corners
 * (circumradius `r`, corner arc radius `cornerRadius`, centred on `(cx, cy)`).
 */
export function roundedPentagonPath(r: number, cornerRadius: number, cx = 0, cy = 0): string {
  const pts = PENTAGON_VERTICES.map(([x, y]) => [cx + x * r, cy + y * r] as const);
  const d = cornerRadius * Math.tan(Math.PI / 5);
  const segs = pts.map((p, i) => {
    const prev = pts[(i + 4) % 5]!;
    const next = pts[(i + 1) % 5]!;
    const vin = [prev[0] - p[0], prev[1] - p[1]] as const;
    const vout = [next[0] - p[0], next[1] - p[1]] as const;
    const lin = Math.hypot(vin[0], vin[1]);
    const lout = Math.hypot(vout[0], vout[1]);
    return [
      [p[0] + (vin[0] / lin) * d, p[1] + (vin[1] / lin) * d],
      [p[0] + (vout[0] / lout) * d, p[1] + (vout[1] / lout) * d],
    ] as const;
  });
  let out = `M ${segs[0]![1][0].toFixed(2)} ${segs[0]![1][1].toFixed(2)}`;
  for (let i = 1; i <= 5; i++) {
    const [a, b] = segs[i % 5]!;
    out += ` L ${a[0].toFixed(2)} ${a[1].toFixed(2)} A ${cornerRadius} ${cornerRadius} 0 0 1 ${b[0].toFixed(2)} ${b[1].toFixed(2)}`;
  }
  return `${out} Z`;
}
