/**
 * The glass edges' picture (glass-paint.ts) reads linear-gradient backgrounds —
 * the Agenda's blocked-time stripes — so they run on under the glass instead
 * of stopping where it begins.
 */
import { describe, expect, it } from 'vitest';

import { linearGradients } from '../src/glass-paint';

describe('linearGradients', () => {
  it('reads a blocked-off block’s repeating stripes as Chrome computes them', () => {
    const g = linearGradients(
      'repeating-linear-gradient(-45deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0) 6px, rgba(100, 110, 125, 0.08) 6px, rgba(100, 110, 125, 0.08) 12px)',
    );
    expect(g).toEqual([
      {
        repeating: true,
        angle: -45,
        stops: [
          { color: 'rgba(0, 0, 0, 0)', at: null, px: false },
          { color: 'rgba(0, 0, 0, 0)', at: 6, px: true },
          { color: 'rgba(100, 110, 125, 0.08)', at: 6, px: true },
          { color: 'rgba(100, 110, 125, 0.08)', at: 12, px: true },
        ],
      },
    ]);
  });

  it('reads the drag stripes’ tiled gradient, with % stops', () => {
    const [g] = linearGradients(
      'linear-gradient(135deg, rgba(100, 110, 125, 0.13) 25%, rgba(0, 0, 0, 0) 25%, rgba(0, 0, 0, 0) 50%, rgba(100, 110, 125, 0.13) 50%, rgba(100, 110, 125, 0.13) 75%, rgba(0, 0, 0, 0) 75%)',
    );
    expect(g?.repeating).toBe(false);
    expect(g?.angle).toBe(135);
    expect(g?.stops.map((s) => s.at)).toEqual([0.25, 0.25, 0.5, 0.5, 0.75, 0.75]);
  });

  it('takes side keywords, and leaves out what is not a linear gradient', () => {
    expect(linearGradients('linear-gradient(to right, red, blue)')[0]?.angle).toBe(90);
    expect(linearGradients('linear-gradient(red, blue)')[0]?.angle).toBe(180);
    expect(linearGradients('none')).toEqual([]);
    expect(linearGradients('url("a.png")')).toEqual([]);
    expect(linearGradients('radial-gradient(red, blue)')).toEqual([]);
  });
});
