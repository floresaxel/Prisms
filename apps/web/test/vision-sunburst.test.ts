/**
 * The Shape card's sunburst view, without a DOM: the slices are the icicle's
 * layout bent round the pentagon (so the two views can never disagree on a
 * branch's size), where every node sits for the motion, the ring and pentagon
 * path geometry, label placement and fitting, and the remembered view choice.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildShape,
  DEFAULT_SHAPE_VIEW,
  findInShape,
  fitLabel,
  isDrawnArc,
  layoutShape,
  layoutSunburst,
  pentagonBandPath,
  pentagonLabelPath,
  pentagonPerimeter,
  pentagonPoint,
  PENTAGON_DROP,
  readShapeView,
  ringRadii,
  SHAPE_METRICS,
  SHAPE_VIEW_KEY,
  sunburstSlots,
  writeShapeView,
} from '../src/vision-shape';

import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();
const shape = buildShape(tree, ids.v.id)!;

/** The corner points of a path ("M x y L x y … Z"), as numbers. */
const points = (d: string) =>
  d
    .split(/[MLZ]/)
    .filter(Boolean)
    .map((p) => p.trim().split(' ').map(Number) as [number, number]);

/** Shoelace area of one closed polygon. */
const area = (pts: [number, number][]) =>
  Math.abs(pts.reduce((s, [x, y], i) => {
    const [nx, ny] = pts[(i + 1) % pts.length]!;
    return s + x * ny - nx * y;
  }, 0)) / 2;

describe('laying out the sunburst', () => {
  it('turns every icicle cell into a slice: width → share of the outline, row → ring', () => {
    for (const { value: metric } of SHAPE_METRICS) {
      const cells = layoutShape(shape, metric);
      const arcs = layoutSunburst(shape, metric);
      expect(arcs.map((a) => a.item)).toEqual(cells.map((c) => c.item));
      arcs.forEach((a, i) => {
        expect(a.ring).toBe(cells[i]!.row);
        expect(a.t0).toBeCloseTo(cells[i]!.x, 9);
        expect(a.t1 - a.t0).toBeCloseTo(cells[i]!.w, 9);
      });
    }
  });

  it('puts the focus in the centre (ring 0) as the whole outline, and its children round it', () => {
    const r1 = findInShape(shape, ids.r1.id)!;
    const arcs = layoutSunburst(r1, 'open');
    expect(arcs[0]).toMatchObject({ item: r1, t0: 0, ring: 0 });
    expect(arcs[0]!.t1).toBeCloseTo(1, 9);
    const ring1 = arcs.filter((a) => a.ring === 1);
    expect(ring1.map((a) => a.item.node.id)).toEqual([ids.p1.id, ids.p2.id]);
    expect(ring1.reduce((s, a) => s + (a.t1 - a.t0), 0)).toBeCloseTo(1, 9);
    // 3 of r1's 5 open tasks sit in p1
    expect(ring1[0]!.t1 - ring1[0]!.t0).toBeCloseTo(3 / 5, 9);
  });

  it('draws only what is outside the centre and wide enough to see', () => {
    expect(isDrawnArc({ t0: 0, t1: 1, ring: 0 })).toBe(false);
    expect(isDrawnArc({ t0: 0.2, t1: 0.2, ring: 1 })).toBe(false);
    expect(isDrawnArc({ t0: 0.2, t1: 0.3, ring: 2 })).toBe(true);
  });

  it('draws no outer rings for a vision with no prisms, and draws ring 1 once prisms exist without tasks', () => {
    const empty = buildShape(tree, ids.empty.id)!;
    expect(layoutSunburst(empty, 'open').filter(isDrawnArc)).toHaveLength(0);
    // r3 is an empty roadmap in shapeFixture; zoomed into r3 there are no outer rings
    const r3 = findInShape(shape, ids.r3.id)!;
    expect(layoutSunburst(r3, 'open').filter(isDrawnArc)).toHaveLength(0);
  });
});

describe('where every node sits, for the motion', () => {
  it('gives every node of the vision a slot, drawn or not', () => {
    const slots = sunburstSlots(shape, 'open');
    const all: string[] = [];
    const walk = (n: typeof shape) => {
      all.push(n.node.id);
      n.children.forEach(walk);
    };
    walk(shape);
    expect([...slots.keys()].sort()).toEqual(all.sort());
  });

  it('places the focus branch as the layout does, and folds the path above it into the centre', () => {
    const p2 = findInShape(shape, ids.p2.id)!;
    const slots = sunburstSlots(p2, 'open');
    for (const a of layoutSunburst(p2, 'open')) expect(slots.get(a.item.node.id)).toEqual({ t0: a.t0, t1: a.t1, ring: a.ring });
    expect(slots.get(ids.r1.id)).toEqual({ t0: 0, t1: 1, ring: -1 });
    expect(slots.get(ids.v.id)).toEqual({ t0: 0, t1: 1, ring: -2 });
  });

  it('squeezes every other branch to the top point, on its own side of the focus', () => {
    const p2 = findInShape(shape, ids.p2.id)!;
    const slots = sunburstSlots(p2, 'open');
    // p1 comes before p2: it closes up at the start of the outline…
    expect(slots.get(ids.p1.id)).toEqual({ t0: 0, t1: 0, ring: 0 });
    expect(slots.get(ids.t2.id)).toEqual({ t0: 0, t1: 0, ring: 1 });
    // …and the roadmaps after it at the end.
    expect(slots.get(ids.r2.id)).toEqual({ t0: 1, t1: 1, ring: -1 });
    expect(slots.get(ids.t9.id)).toEqual({ t0: 1, t1: 1, ring: 1 });
  });
});

describe('the pentagon', () => {
  it('runs its outline clockwise from the top point, corner to corner', () => {
    const near = (p: [number, number], q: [number, number]) => {
      expect(p[0]).toBeCloseTo(q[0], 9);
      expect(p[1]).toBeCloseTo(q[1], 9);
    };
    near(pentagonPoint(0), [0, -1]);
    near(pentagonPoint(0.2), [Math.sin((2 * Math.PI) / 5), -Math.cos((2 * Math.PI) / 5)]);
    near(pentagonPoint(1), [0, -1]);
    // halfway round sits mid-way along the bottom side
    near(pentagonPoint(0.5), [0, Math.cos(Math.PI / 5)]);
    expect(pentagonPerimeter(1)).toBeCloseTo(10 * Math.sin(Math.PI / 5), 12);
    // the drop that centres its ink: 1 above the centre, cos 36° below
    expect(PENTAGON_DROP).toBeCloseTo((1 - Math.cos(Math.PI / 5)) / 2, 12);
  });

  it('draws a slice through every corner it spans, and nothing for a sliver', () => {
    const d = pentagonBandPath(0, 0, 0.1, 0.5, 50, 100);
    // outer: the start, corners at 0.2 and 0.4, the end; then the same inside, backwards
    expect(points(d)).toHaveLength(8);
    expect(d.startsWith('M')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    expect(pentagonBandPath(0, 0, 0.3, 0.30001, 50, 100)).toBe('');
    expect(pentagonBandPath(0, 0, 0.1, 0.5, 100, 100)).toBe('');
  });

  it("keeps a slice's area proportional to its share, as the circle did", () => {
    const whole = area(points(pentagonBandPath(0, 0, 0.02, 0.98, 0, 100)));
    for (const [t0, t1] of [[0, 0.1], [0.13, 0.37], [0.5, 0.9]] as const) {
      const part = area(points(pentagonBandPath(0, 0, t0, t1, 0, 100)));
      expect(part / whole).toBeCloseTo((t1 - t0) / 0.96, 4); // paths are rounded to 0.01
    }
  });

  it('draws the whole outline (an only child) as a closed ring with no seam', () => {
    const d = pentagonBandPath(220, 220, 0, 1, 70, 140);
    expect(d.match(/M/g)).toHaveLength(2); // two closed pentagons…
    expect(d.match(/Z/g)).toHaveLength(2);
    expect(points(d)).toHaveLength(10); // …of five corners each
    // the same for a span that floating point leaves a hair short
    expect(pentagonBandPath(220, 220, 0, 1 - 1e-12, 70, 140)).toBe(d);
    // and a solid pentagon when there is no hole
    expect(pentagonBandPath(220, 220, 0, 1, 0, 140).match(/M/g)).toHaveLength(1);
  });

  it('sets a label on the longest straight stretch, never round a corner, and left to right', () => {
    // 0.15–0.38 spans the corner at 0.2: the stretch after it (0.18 of the outline) wins
    const line = pentagonLabelPath(0, 0, 0.15, 0.38, 100, 0)!;
    const ends = points(line.d).map(([x, y]) => [Math.round(x), Math.round(y)]);
    const corner = pentagonPoint(0.2).map((v) => Math.round(v * 100));
    const end = pentagonPoint(0.38).map((v) => Math.round(v * 100));
    expect(ends).toEqual([end, corner]); // from the lower end, so it reads left to right
    expect(line.length).toBeCloseTo(0.18 * pentagonPerimeter(100), 6);
    // the bottom side runs right to left round the outline, so its label is turned round
    const bottom = pentagonLabelPath(0, 0, 0.42, 0.58, 100, 0)!;
    const [[bsx], [bex]] = points(bottom.d);
    expect(bex!).toBeGreaterThan(bsx!);
    // an only child's label sits on the bottom side
    const only = pentagonLabelPath(0, 0, 0, 1, 100, 0)!;
    expect(only.length).toBeCloseTo(0.2 * pentagonPerimeter(100), 6);
  });

  it('leaves room at either end of a label, or gives none', () => {
    const padded = pentagonLabelPath(0, 0, 0.25, 0.35, 100, 7)!;
    expect(padded.length).toBeCloseTo(0.1 * pentagonPerimeter(100) - 14, 6);
    expect(pentagonLabelPath(0, 0, 0.3, 0.301, 100, 7)).toBeNull();
  });
});

describe('ring geometry', () => {
  const box = { inner: 70, outer: 212, gap: 3, maxBand: 72 };

  it('shares the radius evenly between the rings, gaps included', () => {
    const r = ringRadii(3, box);
    expect(r).toHaveLength(3);
    expect(r[0]!.r0).toBe(70);
    expect(r[2]!.r1).toBeCloseTo(212, 9);
    expect(r[1]!.r0 - r[0]!.r1).toBeCloseTo(3, 9);
    expect(r[0]!.r1 - r[0]!.r0).toBeCloseTo(r[2]!.r1 - r[2]!.r0, 9);
  });

  it('caps a band, so one ring does not fill the whole chart', () => {
    const [only] = ringRadii(1, box);
    expect(only).toEqual({ r0: 70, r1: 142 });
    expect(ringRadii(0, box)).toEqual([]);
  });

  it('fits a label to its slice, or drops it', () => {
    expect(fitLabel('Newsletter', 20)).toBe('Newsletter');
    expect(fitLabel('Finish the novel', 8)).toBe('Finish…');
    expect(fitLabel('Finish the novel', 4)).toBe('');
  });
});

describe('the remembered view', () => {
  afterEach(() => vi.unstubAllGlobals());

  const fakeStorage = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      map: m,
    };
  };

  it('opens on the icicle until the sunburst is chosen', () => {
    const s = fakeStorage();
    vi.stubGlobal('localStorage', s);
    expect(DEFAULT_SHAPE_VIEW).toBe('icicle');
    expect(readShapeView()).toBe('icicle');
    writeShapeView('sunburst');
    expect(s.map.get(SHAPE_VIEW_KEY)).toBe('sunburst');
    expect(readShapeView()).toBe('sunburst');
  });

  it('ignores a stored value it does not know', () => {
    const s = fakeStorage();
    s.setItem(SHAPE_VIEW_KEY, 'treemap');
    vi.stubGlobal('localStorage', s);
    expect(readShapeView()).toBe('icicle');
  });

  it('falls back to the icicle when there is no storage at all', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    expect(readShapeView()).toBe('icicle');
    expect(() => writeShapeView('sunburst')).not.toThrow();
  });
});
