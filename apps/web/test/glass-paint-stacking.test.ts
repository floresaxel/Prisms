// @vitest-environment jsdom
/**
 * The glass edges' picture (glass-paint.ts) stacks siblings as the page does: the
 * Agenda's now line comes before the blocks in the document but is lifted over
 * them by its z-index, so it must be over them under the glass too.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { paintTree, type Icons } from '../src/glass-paint';

const icons = { get: () => null } as unknown as Icons;

/** The colours filled, in the order they are painted, for boxes given by their CSS. */
function painted(boxes: string[]): string[] {
  const root = document.createElement('div');
  for (const css of boxes) {
    const el = document.createElement('div');
    el.style.cssText = css;
    el.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
    root.appendChild(el);
  }
  document.body.appendChild(root);
  const fills: string[] = [];
  const none = () => {};
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    save: none,
    restore: none,
    beginPath: none,
    clip: none,
    rect: none,
    roundRect: none,
    fill: () => fills.push(ctx.fillStyle),
  };
  paintTree(ctx as unknown as CanvasRenderingContext2D, root, { ox: 0, oy: 0, icons });
  return fills;
}

const RED = 'rgb(255, 0, 0)';
const GREEN = 'rgb(0, 128, 0)';
const BLUE = 'rgb(0, 0, 255)';
const box = (color: string, css = '') => `position: absolute; background-color: ${color}; ${css}`;

describe('paintTree stacking', () => {
  afterEach(() => document.body.replaceChildren());

  it('paints the now line over the blocks that come after it', () => {
    expect(painted([box(RED, 'z-index: 3'), box(GREEN), box(BLUE)])).toEqual([GREEN, BLUE, RED]);
  });

  it('paints a higher z-index over a lower one, and equals in document order', () => {
    expect(painted([box(RED, 'z-index: 5'), box(GREEN, 'z-index: 3'), box(BLUE, 'z-index: 3')])).toEqual([GREEN, BLUE, RED]);
  });

  it('leaves a z-index that does nothing (not positioned) out of it', () => {
    expect(painted([`position: static; z-index: 3; background-color: ${RED}`, box(GREEN)])).toEqual([RED, GREEN]);
  });
});
