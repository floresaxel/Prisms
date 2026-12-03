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
