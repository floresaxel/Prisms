// @vitest-environment jsdom
/**
 * The glass edges' picture (glass-paint.ts) keeps a card's hard inset shadow —
 * the Agenda's To schedule cards are edged in their vision's colour that way —
 * so a card going under the glass keeps its colour rather than losing it there.
 */
import { describe, expect, it } from 'vitest';

import { insetBands, paintTree, type Icons } from '../src/glass-paint';

describe('insetBands', () => {
  it('reads the hard inset shadows, and only those', () => {
    expect(insetBands('rgb(225, 29, 72) 3px 0px 0px 0px inset')).toEqual([{ color: 'rgb(225, 29, 72)', x: 3, y: 0 }]);
    // a card being hovered: its edge, then a soft drop shadow that the picture leaves out
    expect(insetBands('rgb(225, 29, 72) 3px 0px 0px 0px inset, rgba(16, 24, 40, 0.06) 0px 1px 2px 0px')).toEqual([{ color: 'rgb(225, 29, 72)', x: 3, y: 0 }]);
    expect(insetBands('inset 0px -1px 0px 0px rgb(1, 2, 3)')).toEqual([{ color: 'rgb(1, 2, 3)', x: 0, y: -1 }]);
  });

  it('leaves out soft, spread, clear or outer shadows', () => {
    expect(insetBands('none')).toEqual([]);
    expect(insetBands('rgba(16, 24, 40, 0.2) 0px 10px 30px -12px')).toEqual([]);
    expect(insetBands('rgb(1, 2, 3) 3px 0px 4px 0px inset')).toEqual([]);
    expect(insetBands('rgb(1, 2, 3) 0px 0px 0px 2px inset')).toEqual([]);
    expect(insetBands('rgba(1, 2, 3, 0) 3px 0px 0px 0px inset')).toEqual([]);
  });
});

/** A 2D context that only records what is drawn. */
function recorder() {
  const calls: string[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'),
    clip: () => calls.push('clip'),
    rect: (x: number, y: number, w: number, h: number) => calls.push(`rect ${x} ${y} ${w} ${h}`),
    roundRect: (x: number, y: number, w: number, h: number, r: number) => calls.push(`roundRect ${x} ${y} ${w} ${h} ${r}`),
    fill: (rule?: string) => calls.push(`fill ${String(ctx.fillStyle)}${rule ? ` ${rule}` : ''}`),
    stroke: () => calls.push(`stroke ${String(ctx.strokeStyle)}`),
    fillRect: () => calls.push('fillRect'),
    fillText: () => calls.push('fillText'),
    drawImage: () => calls.push('drawImage'),
    measureText: () => ({ width: 0 }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('paintTree', () => {
  it('paints a card’s coloured inset edge: the band inside its left border, clipped to its rounding', () => {
    const root = document.createElement('ul');
    const card = document.createElement('li');
    card.style.cssText = 'border: 1px solid rgb(225, 229, 236); border-top-left-radius: 11px; /* (jsdom does not expand the shorthand) */ background-color: rgb(255, 255, 255); box-shadow: rgb(225, 29, 72) 3px 0px 0px 0px inset;';
    root.appendChild(card);
    document.body.appendChild(root);
    card.getBoundingClientRect = () => new DOMRect(10, 20, 200, 50);

    const { ctx, calls } = recorder();
    paintTree(ctx, root, { ox: 0, oy: 0, icons: { get: () => null } as unknown as Icons });

    // the inside of the border (1px in all round), rounded one px less than the card
    const clip = calls.indexOf('roundRect 11 21 198 48 10');
    expect(clip).toBeGreaterThan(-1);
    expect(calls[clip + 1]).toBe('clip');
    // the band: that rounded inside, less the same rounded shape moved 3px right —
    // so it wraps round the corners as the browser draws it, not cut off by them
    expect(calls.slice(clip + 2, clip + 6)).toEqual(['beginPath', 'roundRect 11 21 198 48 10', 'roundRect 14 21 198 48 10', 'fill rgb(225, 29, 72) evenodd']);
    root.remove();
  });

  it('a row painted whole (the glass caches each row so) draws its own card: fill, colour edge, rounded outline', () => {
    const row = document.createElement('li');
    row.style.cssText =
      'border: 1px solid rgb(225, 229, 236); border-top-left-radius: 11px; background-color: rgb(255, 255, 255); box-shadow: rgb(225, 29, 72) 3px 0px 0px 0px inset;';
    document.body.appendChild(row);
    row.getBoundingClientRect = () => new DOMRect(100, 300, 200, 50);

    const { ctx, calls } = recorder();
    paintTree(ctx, row, { ox: 100, oy: 300, icons: { get: () => null } as unknown as Icons, rootOpacity: true, withRoot: true });
    expect(calls).toContain('fill rgb(255, 255, 255)');
    expect(calls).toContain('fill rgb(225, 29, 72) evenodd');
    expect(calls).toContain('roundRect 0.5 0.5 199 49 10.5'); // the outline, rounded as the card is
    expect(calls).toContain('stroke rgb(225, 229, 236)');

    // without `withRoot` only what is inside the row is painted (the caller's own box)
    const inside = recorder();
    paintTree(inside.ctx, row, { ox: 100, oy: 300, icons: { get: () => null } as unknown as Icons });
    expect(inside.calls).toEqual([]);
    row.remove();
  });
});
