// @vitest-environment jsdom
/** The blocks the pointer is on or close to wear data-near, which is what shows their check. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isNear, NEAR_PX, trackNear } from '../src/near-block';

const BOX = { left: 100, right: 200, top: 100, bottom: 150 };

describe('isNear', () => {
  it('is true on the block and up to its reach, corners rounded', () => {
    expect(isNear(BOX, 150, 120)).toBe(true);
    expect(isNear(BOX, 200 + NEAR_PX, 120)).toBe(true);
    expect(isNear(BOX, 201 + NEAR_PX, 120)).toBe(false);
    expect(isNear(BOX, 200 + NEAR_PX, 150 + NEAR_PX)).toBe(false);
  });
});

describe('trackNear', () => {
  let root: HTMLElement;
  let stop: () => void;
  const add = (bid: string, cls: string, box: typeof BOX, check = true) => {
    const el = document.createElement('div');
    el.className = cls;
    el.dataset.bid = bid;
    if (check) el.innerHTML = '<button class="px-cal-check"></button>';
    el.getBoundingClientRect = () => box as DOMRect;
    root.appendChild(el);
    return el;
  };
  const point = (type: string, x = 0, y = 0, over: Record<string, unknown> = {}) =>
    root.dispatchEvent(Object.assign(new MouseEvent(type, { clientX: x, clientY: y, buttons: 0 }), { pointerType: 'mouse', ...over }));

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => (f(0), 0));
    root = document.body.appendChild(document.createElement('div'));
    stop = trackNear(root);
  });
  afterEach(() => {
    stop();
    root.remove();
    vi.unstubAllGlobals();
  });

  it('marks what the pointer is close to, and clears it as it goes', () => {
    const a = add('a', 'px-cal-block', BOX);
    const b = add('b', 'px-cal-block', { left: 100, right: 200, top: 300, bottom: 350 });
    const event = add('c', 'px-cal-block', BOX, false);
    point('pointermove', 150, 155);
    expect([a, b, event].map((el) => el.hasAttribute('data-near'))).toEqual([true, false, false]);
    point('pointermove', 150, 320);
    expect([a, b].map((el) => el.hasAttribute('data-near'))).toEqual([false, true]);
    point('pointerleave');
    expect(b.hasAttribute('data-near')).toBe(false);
  });

  it('marks every piece of an all-day bar', () => {
    const pieces = [BOX, { left: 400, right: 500, top: 100, bottom: 150 }].map((box) => add('day', 'px-cal-allday-item', box));
    point('pointermove', 150, 120);
    expect(pieces.every((el) => el.hasAttribute('data-near'))).toBe(true);
  });

  it('leaves things alone while something is carried', () => {
    const a = add('a', 'px-cal-block', BOX);
    const held = new MouseEvent('pointermove', { clientX: 150, clientY: 120, buttons: 1 });
    root.dispatchEvent(held);
    expect(a.hasAttribute('data-near')).toBe(false);
  });
});
