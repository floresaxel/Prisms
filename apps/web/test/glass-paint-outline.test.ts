// @vitest-environment jsdom
/**
 * The glass edges' picture (glass-paint.ts) keeps an element's outline — the
 * Agenda's selected block is ringed that way — so a selected block going under
 * the glass keeps its ring rather than losing it where the glass begins.
 */
import { describe, expect, it } from 'vitest';

import { paintTree, type Icons } from '../src/glass-paint';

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
    stroke: () => calls.push(`stroke ${String(ctx.strokeStyle)} ${ctx.lineWidth}`),
    fillRect: () => calls.push('fillRect'),
    fillText: () => calls.push('fillText'),
    drawImage: () => calls.push('drawImage'),
    measureText: () => ({ width: 0 }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const icons = { get: () => null } as unknown as Icons;

describe('paintTree outlines', () => {
  it('rings a selected block outside its box, rounded as the browser rounds it', () => {
    const root = document.createElement('div');
    const block = document.createElement('div');
    // (jsdom does not expand the shorthands)
    block.style.cssText = 'overflow: hidden; border-top-left-radius: 7px; outline-style: solid; outline-width: 2px; outline-color: rgb(76, 139, 245);';
    root.appendChild(block);
    document.body.appendChild(root);
    block.getBoundingClientRect = () => new DOMRect(10, 20, 200, 50);

    const { ctx, calls } = recorder();
    paintTree(ctx, root, { ox: 0, oy: 0, icons });
    // centred 1px outside the box (half its 2px width), the radius grown by as much
    const ring = calls.indexOf('roundRect 9 19 202 52 8');
    expect(ring).toBeGreaterThan(-1);
    expect(calls[ring + 1]).toBe('stroke rgb(76, 139, 245) 2');
    // its own `overflow: hidden` clips what is inside it, not the ring outside it
    expect(calls).not.toContain('rect 10 20 200 50');
    root.remove();
  });

  it('paints the ring of a block just past the band, which reaches into it', () => {
    const root = document.createElement('div');
    const block = document.createElement('div');
    block.style.cssText = 'outline-style: solid; outline-width: 2px; outline-color: rgb(76, 139, 245);';
    root.appendChild(block);
    document.body.appendChild(root);
    block.getBoundingClientRect = () => new DOMRect(10, 102, 200, 50);

    const { ctx, calls } = recorder();
    paintTree(ctx, root, { ox: 0, oy: 0, icons, bands: [{ top: 0, bottom: 100 }] });
    expect(calls).toContain('stroke rgb(76, 139, 245) 2');
    root.remove();
  });

  it('draws no ring without an outline', () => {
    const root = document.createElement('div');
    const block = document.createElement('div');
    block.style.cssText = 'outline-style: none; outline-width: 2px; outline-color: rgb(76, 139, 245);';
    root.appendChild(block);
    document.body.appendChild(root);
    block.getBoundingClientRect = () => new DOMRect(10, 20, 200, 50);

    const { ctx, calls } = recorder();
    paintTree(ctx, root, { ox: 0, oy: 0, icons });
    expect(calls.some((s) => s.startsWith('stroke'))).toBe(false);
    root.remove();
  });
});
