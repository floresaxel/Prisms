// @vitest-environment jsdom
/**
 * The glass edges' picture (glass-paint.ts) cuts a long title with "…" where the
 * browser does, so a To schedule card reads the same under the glass as above it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { paintTree, type Icons } from '../src/glass-paint';

const TITLE = 'Make it so that you can select text';
const CH = 10; // every character is 10px wide

/** What is written when the title's text comes back as `rects` in a 200px box. */
function drawn(rects: DOMRect[]): string[] {
  const written: string[] = [];
  const noop = () => undefined;
  const ctx = {
    save: noop, restore: noop, beginPath: noop, clip: noop, rect: noop, roundRect: noop, fill: noop, stroke: noop, fillRect: noop,
    fillText: (t: string) => written.push(t),
    measureText: (t: string) => ({ width: t.length * CH, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }),
  } as unknown as CanvasRenderingContext2D;
  const root = document.createElement('div');
  const title = document.createElement('span');
  title.style.cssText = 'overflow-x: hidden; overflow-y: hidden; text-overflow: ellipsis; white-space: nowrap;';
  title.textContent = TITLE;
  root.appendChild(title);
  document.body.appendChild(root);
  title.getBoundingClientRect = () => new DOMRect(0, 0, 200, 18);
  const range = { selectNodeContents: noop, setStart: noop, setEnd: noop, getClientRects: () => rects };
  vi.spyOn(document, 'createRange').mockReturnValue(range as unknown as Range);
  paintTree(ctx, root, { ox: 0, oy: 0, icons: { get: () => null } as unknown as Icons });
  root.remove();
  return written;
}

afterEach(() => vi.restoreAllMocks());

describe('paintTree ellipsis', () => {
  const whole = new DOMRect(0, 0, TITLE.length * CH, 18);

  it('ends in "…" when Chromium gives the whole line and the part shown', () => {
    // the space before the "…" is kept, as the browser keeps it
    expect(drawn([whole, new DOMRect(0, 0, 160, 18)])).toEqual(['Make it so that …']);
  });

  it('ends in "…" when the browser gives the whole line only', () => {
    expect(drawn([whole])).toEqual([`${TITLE.slice(0, 19)}…`]);
  });

  it('still writes a wrapped line word by word', () => {
    expect(drawn([new DOMRect(0, 0, 190, 18), new DOMRect(0, 18, 150, 18)])).toEqual(TITLE.split(' '));
  });
});
