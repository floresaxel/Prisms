// @vitest-environment jsdom
/**
 * What the glass ends paint from (glass-edges.ts, glass-paint.ts): a tall row's strips
 * land on whole device rows, exactly where painting straight onto the picture would
 * have put them; the rows' pictures and the icons' images are kept only so far.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RowCache, tileHeight, tilesFor } from '../src/glass-edges';
import { Icons, Recent } from '../src/glass-paint';

describe('tilesFor', () => {
  it('covers the part with no gap or overlap, each tile on a whole device row, wherever the list is scrolled', () => {
    let seed = 11;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const T = tileHeight(dpr);
      for (let i = 0; i < 400; i++) {
        const part = 34 + Math.floor(next() * 73);
        const at = next() < 0.5 ? 0 : part;
        // the list stops on whole device px, give or take what scrollTop loses
        const scroll = Math.round(next() * 1500 * dpr) / dpr + (next() < 0.3 ? 3e-6 : 0);
        const from = scroll + (next() < 0.5 ? -24 : 400 - Math.floor(next() * 80));
        const { frac, tiles } = tilesFor(at, from, part, dpr);
        const d0 = (at - from) * dpr;
        expect(frac).toBeGreaterThanOrEqual(0);
        expect(frac).toBeLessThan(1);
        expect(tiles[0]!.dest).toBeLessThanOrEqual(at * dpr);
        expect(tiles.at(-1)!.dest + T).toBeGreaterThanOrEqual((at + part) * dpr - 1e-6);
        tiles.forEach((t, n) => {
          expect(Number.isInteger(t.dest)).toBe(true);
          if (n > 0) expect(t.dest - tiles[n - 1]!.dest).toBe(T);
          // content y goes to canvas row y * dpr + d0, whichever tile it is in
          expect(t.dest - t.y * dpr).toBeCloseTo(d0, 2);
        });
      }
    }
  });

  it('gives the same tiles while the list scrolls by whole device px, so they can be used again', () => {
    const a = tilesFor(0, 100, 106, 1.25);
    const b = tilesFor(0, 100 + 8 / 1.25, 106, 1.25);
    expect(b.frac).toBeCloseTo(a.frac, 6);
    const shared = b.tiles.filter((t) => a.tiles.some((u) => u.k === t.k));
    expect(shared.length).toBeGreaterThan(0);
    for (const t of shared) expect(a.tiles.find((u) => u.k === t.k)!.dest - t.dest).toBe(8);
  });
});

describe('RowCache', () => {
  const row = (w: number, h: number, dpr = 1) => ({ w, h, dpr });
  it('lets the longest unused go once they are over the area, but never below the least it keeps', () => {
    const c = new RowCache<string, ReturnType<typeof row>>();
    for (const k of ['a', 'b', 'c', 'd', 'e']) c.set(k, row(100, 10));
    expect(c.area).toBe(5000);
    c.get('a', true); // drawn again: now the most recent
    c.get('b'); // only looked at
    const b = c.get('b');
    expect(c.trim(3000, 2)).toEqual([b, expect.anything()]);
    expect([...'abcde'].filter((k) => c.get(k))).toEqual(['a', 'd', 'e']);
    expect(c.trim(0, 2)).toHaveLength(1);
    expect(c.size).toBe(2);
    expect(c.area).toBe(2000);
  });
  it('counts a row by its canvas, and forgets it whole', () => {
    const c = new RowCache<string, ReturnType<typeof row>>();
    c.set('a', row(100.2, 10, 1.5));
    expect(c.area).toBe(151 * 15);
    c.set('a', row(100, 10, 2)); // drawn again at another size
    expect(c.area).toBe(200 * 20);
    c.delete('a');
    expect([c.area, c.size]).toEqual([0, 0]);
    c.set('b', row(10, 10));
    expect(c.clear()).toHaveLength(1);
    expect([c.area, c.size]).toEqual([0, 0]);
  });
});

describe('Recent', () => {
  it('drops the longest unused past its cap', () => {
    const r = new Recent<string, number | null>(2);
    r.set('a', 1);
    r.set('b', null);
    expect(r.get('a')).toBe(1);
    r.set('c', 3);
    expect([r.has('a'), r.has('b'), r.has('c')]).toEqual([true, false, true]);
  });
});

describe('Icons', () => {
  const realImage = window.Image;
  afterEach(() => {
    window.Image = realImage;
    document.body.innerHTML = '';
  });
  const svg = (attrs: string, inner = '<path d="M0 0h4v4z" class="x" data-k="1"/>') => {
    const d = document.createElement('div');
    d.innerHTML = `<svg viewBox="0 0 4 4" ${attrs}>${inner}</svg>`;
    document.body.appendChild(d);
    return d.firstElementChild as SVGSVGElement;
  };
  const fakeImages = () => {
    const made: { src: string }[] = [];
    window.Image = class {
      src = '';
      constructor() {
        made.push(this);
      }
      decode = () => Promise.resolve();
    } as unknown as typeof Image;
    return made;
  };

  it('makes one image for marks that differ only in what names them, and says while it is being made', async () => {
    const made = fakeImages();
    const icons = new Icons();
    icons.onReady = vi.fn();
    const missing = vi.fn();
    expect(icons.get(svg('data-testid="dot-1" class="a" aria-label="One"'), 10, 10, missing)).toBeNull();
    expect(missing).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(icons.onReady).toHaveBeenCalledTimes(1);
    const img = icons.get(svg('data-testid="dot-2" class="b" aria-label="Two"'), 10, 10, missing);
    expect(img).not.toBeNull();
    expect(missing).toHaveBeenCalledTimes(1);
    expect(made).toHaveLength(1);
    expect(decodeURIComponent(made[0]!.src)).not.toMatch(/data-testid|aria-label|class=/);
    // another size is another image
    icons.get(svg('data-testid="dot-3"'), 12, 12, missing);
    expect(made).toHaveLength(2);
  });

  it('keeps an id something in the icon is drawn by', () => {
    const made = fakeImages();
    new Icons().get(svg('id="gone"', '<defs><linearGradient id="g"/></defs><path d="M0 0h1" fill="url(#g)"/>'), 10, 10);
    expect(decodeURIComponent(made[0]!.src)).toContain('id="g"');
    new Icons().get(svg('id="gone"', '<path id="p" d="M0 0h1"/>'), 10, 10);
    expect(decodeURIComponent(made[1]!.src)).not.toContain('id=');
  });
});