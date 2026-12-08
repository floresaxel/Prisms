// @vitest-environment jsdom
/**
 * Smooth FLIP row transitions on reorder (apps/web/src/row-flip.ts):
 * - pure order-change detection ignores additions and removals (check-offs) so
 *   row-exit.ts is never disturbed;
 * - computes exact vertical deltas and identifies the primary jumper as lead;
 * - animates repositioned rows via WAAPI in ScrollRows / FlipRows, skips on
 *   swapKey changes and under prefers-reduced-motion.
 */
import { createElement, useRef } from 'react';

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FLIP_CLASS,
  FLIP_EASE,
  FLIP_LEAD_CLASS,
  FLIP_MS,
  FlipRows,
  orderChanged,
  planFlipMoves,
} from '../src/row-flip';

interface FakeAnim {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  cancel: ReturnType<typeof vi.fn>;
}

let anims: { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions; anim: FakeAnim }[] = [];
const realAnimate = Element.prototype.animate;

beforeEach(() => {
  anims = [];
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    const anim: FakeAnim = {
      onfinish: null,
      oncancel: null,
      cancel: vi.fn(),
    };
    anims.push({ el: this, frames, opts, anim });
    return anim as unknown as Animation;
  }) as typeof Element.prototype.animate;
});

afterEach(() => {
  cleanup();
  Element.prototype.animate = realAnimate;
});

describe('orderChanged', () => {
  it('returns false for identical orders, additions, and removals', () => {
    expect(orderChanged(['a', 'b', 'c'], ['a', 'b', 'c'])).toBe(false);
    expect(orderChanged(['a', 'b', 'c'], ['a', 'c'])).toBe(false); // check-off / removal
    expect(orderChanged(['a', 'c'], ['x', 'a', 'c'])).toBe(false); // new task added
    expect(orderChanged(['a', 'b', 'c'], ['a', 'd', 'c'])).toBe(false); // replaced in place
    expect(orderChanged([], ['a'])).toBe(false);
    expect(orderChanged(['a'], [])).toBe(false);
  });

  it('returns true when surviving items change relative order (pin / unpin)', () => {
    expect(orderChanged(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'])).toBe(true); // pin to top
    expect(orderChanged(['d', 'a', 'b', 'c'], ['a', 'b', 'c', 'd'])).toBe(true); // unpin
    expect(orderChanged(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(orderChanged(['a', 'b', 'c', 'd'], ['c', 'a', 'd'])).toBe(true); // reorder + removal
  });
});

describe('planFlipMoves', () => {
  it('computes deltas and marks the row pinned to top as lead', () => {
    const before = new Map([['a', 0], ['b', 50], ['c', 100], ['d', 150]]);
    const after = new Map([['d', 0], ['a', 50], ['b', 100], ['c', 150]]);
    const moves = planFlipMoves(before, after);
    expect(moves.get('d')).toEqual({ deltaY: 150, lead: true });
    expect(moves.get('a')).toEqual({ deltaY: -50, lead: false });
    expect(moves.get('b')).toEqual({ deltaY: -50, lead: false });
    expect(moves.get('c')).toEqual({ deltaY: -50, lead: false });
  });

  it('marks the unpinned row dropping down as lead', () => {
    const before = new Map([['d', 0], ['a', 50], ['b', 100], ['c', 150]]);
    const after = new Map([['a', 0], ['b', 50], ['c', 100], ['d', 150]]);
    const moves = planFlipMoves(before, after);
    expect(moves.get('d')).toEqual({ deltaY: -150, lead: true });
    expect(moves.get('a')).toEqual({ deltaY: 50, lead: false });
  });

  it('breaks equal-distance swap ties in favor of the upward mover', () => {
    const before = new Map([['a', 0], ['b', 50]]);
    const after = new Map([['b', 0], ['a', 50]]);
    const moves = planFlipMoves(before, after);
    expect(moves.get('b')).toEqual({ deltaY: 50, lead: true });
    expect(moves.get('a')).toEqual({ deltaY: -50, lead: false });
  });

  it('keeps expanded substeps panels layered with their lead parent row and ignores sub-pixel jitter', () => {
    const before = new Map([['a', 0], ['b', 50], ['sub-b', 100]]);
    const after = new Map([['b', 0], ['sub-b', 50], ['a', 140], ['c', 200]]);
    const moves = planFlipMoves(before, after);
    expect(moves.get('a')).toEqual({ deltaY: -140, lead: true });
    expect(moves.get('b')).toEqual({ deltaY: 50, lead: false });
    expect(moves.get('sub-b')).toEqual({ deltaY: 50, lead: false });
    expect(moves.has('c')).toBe(false);

    const tiny = planFlipMoves(new Map([['a', 10]]), new Map([['a', 10.4]]));
    expect(tiny.size).toBe(0);
  });
});

function TestList({ ids, swapKey = 'all' }: { ids: string[]; swapKey?: string }) {
  const ref = useRef<HTMLUListElement>(null);
  return createElement(
    FlipRows,
    { enabled: true, orderIds: ids, swapKey, listRef: ref },
    createElement(
      'ul',
      { ref },
      ids.map((id) => createElement('li', { key: id, 'data-flip-id': id, 'data-testid': `row-${id}` }, id)),
    ),
  );
}

/** Assign deterministic vertical positions (50px per row) so jsdom reports real geometry. */
function mockRowRects(ul: HTMLUListElement, rowHeight = 50): void {
  ul.getBoundingClientRect = () => ({ top: 100, bottom: 100 + ul.children.length * rowHeight, height: ul.children.length * rowHeight } as DOMRect);
  Array.from(ul.children).forEach((child, index) => {
    (child as HTMLElement).getBoundingClientRect = () =>
      ({ top: 100 + index * rowHeight, bottom: 100 + (index + 1) * rowHeight, height: rowHeight } as DOMRect);
  });
}

describe('FlipRows component', () => {
  it('FLIP-animates rows on pin-to-top and cleans up classes on finish', () => {
    const view = render(createElement(TestList, { ids: ['a', 'b', 'c'] }));
    const ul = view.container.querySelector('ul')!;
    mockRowRects(ul);

    // Override getBoundingClientRect dynamically so after React moves nodes, each
    // row's rect reflects its new DOM index.
    const installDynamicRects = () => {
      ul.getBoundingClientRect = () => ({ top: 100 } as DOMRect);
      for (const child of Array.from(ul.children)) {
        (child as HTMLElement).getBoundingClientRect = () => {
          const idx = Array.from(ul.children).indexOf(child);
          return { top: 100 + idx * 50, height: 50 } as DOMRect;
        };
      }
    };
    installDynamicRects();

    view.rerender(createElement(TestList, { ids: ['c', 'a', 'b'] }));
    expect(anims).toHaveLength(3);

    const byId = new Map(anims.map((a) => [(a.el as HTMLElement).dataset.flipId, a]));
    expect(byId.get('c')!.frames).toEqual([{ transform: 'translateY(100px)' }, { transform: 'none' }]);
    expect(byId.get('c')!.opts).toEqual({ duration: FLIP_MS, easing: FLIP_EASE });
    expect(byId.get('c')!.el.classList.contains(FLIP_CLASS)).toBe(true);
    expect(byId.get('c')!.el.classList.contains(FLIP_LEAD_CLASS)).toBe(true);

    expect(byId.get('a')!.frames).toEqual([{ transform: 'translateY(-50px)' }, { transform: 'none' }]);
    expect(byId.get('a')!.el.classList.contains(FLIP_LEAD_CLASS)).toBe(false);
    expect(byId.get('b')!.frames).toEqual([{ transform: 'translateY(-50px)' }, { transform: 'none' }]);

    for (const a of anims) a.anim.onfinish?.();
    for (const child of Array.from(ul.children)) {
      expect(child.classList.contains(FLIP_CLASS)).toBe(false);
      expect(child.classList.contains(FLIP_LEAD_CLASS)).toBe(false);
    }
  });

  it('does not animate on row removal (check-off) or swapKey change', () => {
    const view = render(createElement(TestList, { ids: ['a', 'b', 'c'], swapKey: 'available' }));
    const ul = view.container.querySelector('ul')!;
    mockRowRects(ul);

    // Check-off removal
    view.rerender(createElement(TestList, { ids: ['a', 'c'], swapKey: 'available' }));
    expect(anims).toHaveLength(0);

    // Switching list/mode via swapKey
    view.rerender(createElement(TestList, { ids: ['c', 'a'], swapKey: 'blocked' }));
    expect(anims).toHaveLength(0);
  });

  it('respects prefers-reduced-motion', () => {
    const realMatch = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as unknown as typeof window.matchMedia;
    try {
      const view = render(createElement(TestList, { ids: ['a', 'b', 'c'] }));
      const ul = view.container.querySelector('ul')!;
      ul.getBoundingClientRect = () => ({ top: 100 } as DOMRect);
      for (const child of Array.from(ul.children)) {
        (child as HTMLElement).getBoundingClientRect = () => ({ top: 100 + Array.from(ul.children).indexOf(child) * 50, height: 50 } as DOMRect);
      }
      view.rerender(createElement(TestList, { ids: ['c', 'a', 'b'] }));
      expect(anims).toHaveLength(0);
    } finally {
      window.matchMedia = realMatch;
    }
  });
});
