/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';

import { revealRows } from '../src/components/rowsReveal';

function setupList(startHeight: number, endHeight: number) {
  const scroller = document.createElement('div');
  scroller.className = 'px-content';
  const group = document.createElement('div');
  const button = document.createElement('button');
  const list = document.createElement('ul');
  list.className = 'px-tl-rows';
  const r1 = document.createElement('li');
  r1.dataset.flipId = 'a';
  r1.getBoundingClientRect = () =>
    ({ top: 0, bottom: 300, left: 0, right: 300, width: 300, height: startHeight - endHeight, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  list.append(r1);
  group.append(list, button);
  scroller.append(group);
  document.body.append(scroller);

  let currentHeight = startHeight;
  let animObj: { onfinish: (() => void) | null; oncancel: (() => void) | null; cancel: () => void };
  list.getBoundingClientRect = () =>
    ({ top: -100, bottom: 200, left: 0, right: 300, width: 300, height: currentHeight, x: 0, y: -100, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(list, 'scrollHeight', { get: () => currentHeight, configurable: true });
  scroller.getBoundingClientRect = () =>
    ({ top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  group.getBoundingClientRect = () =>
    ({ top: -100, bottom: 200, left: 0, right: 300, width: 300, height: currentHeight, x: 0, y: -100, toJSON: () => ({}) }) as DOMRect;
  list.animate = (() => {
    animObj = {
      onfinish: null,
      oncancel: null,
      cancel: vi.fn(),
    };
    return animObj as unknown as Animation;
  }) as typeof list.animate;
  r1.animate = (() => ({ cancel: vi.fn() }) as unknown as Animation) as typeof r1.animate;

  return {
    scroller,
    group,
    button,
    list,
    setHeight: (h: number) => {
      currentHeight = h;
    },
    getAnim: () => animObj!,
    endHeight,
  };
}

describe('revealRows cleanup', () => {
  it('stops rAF loop, clears overflowAnchor, and removes listeners on cancel/unmount', () => {
    let rafId = 0;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafId += 1;
      rafCallbacks.set(rafId, cb);
      return rafId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafCallbacks.delete(id);
    });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));

    const a = setupList(400, 100);
    const removeSpy = vi.spyOn(a.scroller, 'removeEventListener');

    revealRows(a.button, true, () => a.setHeight(100), new Set());
    expect(a.scroller.style.overflowAnchor).toBe('none');
    expect(rafCallbacks.size).toBe(1);

    // Simulate unmount cancelling the WAAPI animation before onfinish fires
    a.list.remove();
    a.getAnim().oncancel?.();

    expect(a.scroller.style.overflowAnchor).toBe('');
    expect(rafCallbacks.size).toBe(0);
    expect(removeSpy).toHaveBeenCalledWith('wheel', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('touchstart', expect.any(Function));
    a.scroller.remove();
  });

  it('ref-counts overflowAnchor across concurrent reveals on the same scroller', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));

    const a = setupList(400, 100);
    const bGroup = document.createElement('div');
    const bBtn = document.createElement('button');
    const bList = document.createElement('ul');
    bList.className = 'px-tl-rows';
    const bRow = document.createElement('li');
    bRow.dataset.flipId = 'b';
    bRow.getBoundingClientRect = () =>
      ({ top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    bRow.animate = (() => ({ cancel: vi.fn() }) as unknown as Animation) as typeof bRow.animate;
    bList.append(bRow);
    bGroup.append(bList, bBtn);
    a.scroller.append(bGroup);

    let bHeight = 300;
    let bAnim: { onfinish: (() => void) | null; oncancel: (() => void) | null; cancel: () => void };
    bList.getBoundingClientRect = () =>
      ({ top: 100, bottom: 400, left: 0, right: 300, width: 300, height: bHeight, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    Object.defineProperty(bList, 'scrollHeight', { get: () => bHeight, configurable: true });
    bList.animate = (() => {
      bAnim = { onfinish: null, oncancel: null, cancel: vi.fn() };
      return bAnim as unknown as Animation;
    }) as typeof bList.animate;

    revealRows(a.button, true, () => a.setHeight(100), new Set());
    revealRows(bBtn, true, () => { bHeight = 100; }, new Set());
    expect(a.scroller.style.overflowAnchor).toBe('none');

    a.getAnim().oncancel?.();
    expect(a.scroller.style.overflowAnchor).toBe('none');

    bAnim!.oncancel?.();
    expect(a.scroller.style.overflowAnchor).toBe('');
    a.scroller.remove();
  });
});
