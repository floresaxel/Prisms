// @vitest-environment jsdom
/**
 * NoteSwap keeps the day you came FROM on screen long enough to fade it out.
 *
 * The behaviour worth pinning is not the fade itself (that is CSS) but what it
 * needs to be possible: two layers alive at once, the old one dropped on time,
 * and — the sharp edge — the outgoing panel MOVED rather than rebuilt, because a
 * rebuild would remount a whole editor and its save machinery just to fade it.
 */
import { createElement, useEffect } from 'react';

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NoteSwap } from '../src/components/NoteSwap';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const mounted: string[] = [];

function Day({ day }: { day: string }) {
  return createElement('div', { 'data-testid': `day-${day}` }, day);
}

/** Stand-in for the note panel that records every MOUNT, so a rebuild is visible. */
function Counted({ day }: { day: string }) {
  useEffect(() => {
    mounted.push(day);
  }, []);
  return createElement('div', { 'data-testid': `day-${day}` }, day);
}

const view = (day: string) =>
  createElement(NoteSwap, { swapKey: day }, createElement(Day, { key: day, day }));

describe('NoteSwap', () => {
  afterEach(() => {
    mounted.length = 0;
  });

  it('holds the outgoing day on screen beside the incoming one', () => {
    vi.useFakeTimers();
    const { rerender } = render(view('2026-08-05'));
    expect(screen.getByTestId('day-2026-08-05')).toBeTruthy();

    act(() => { rerender(view('2026-08-06')); });
    // both alive — this is what lets the two fades overlap
    expect(screen.getByTestId('day-2026-08-05')).toBeTruthy();
    expect(screen.getByTestId('day-2026-08-06')).toBeTruthy();

    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.queryByTestId('day-2026-08-05')).toBeNull();
    expect(screen.getByTestId('day-2026-08-06')).toBeTruthy();
  });

  it('marks the leaving layer, and only it', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(view('2026-08-05'));
    act(() => { rerender(view('2026-08-06')); });
    const layers = [...container.querySelectorAll('.px-note-layer')];
    expect(layers).toHaveLength(2);
    expect(layers.filter((l) => l.classList.contains('px-note-layer--out'))).toHaveLength(1);
    // the ghost is a picture of a day you are no longer on
    expect(layers[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(layers[1]!.getAttribute('aria-hidden')).toBeNull();
  });

  it('does not keep a ghost of the day you just came back to', () => {
    // Switch away and straight back inside the fade. Without dropping the ghost
    // both layers would carry the same key, which React refuses.
    vi.useFakeTimers();
    const { container, rerender } = render(view('2026-08-05'));
    act(() => { rerender(view('2026-08-06')); });
    act(() => { vi.advanceTimersByTime(40); });
    act(() => { rerender(view('2026-08-05')); });
    const layers = [...container.querySelectorAll('.px-note-layer')];
    expect(layers).toHaveLength(2);
    expect(screen.getByTestId('day-2026-08-05')).toBeTruthy();
    // the live layer is the one we returned to, and it is NOT the ghost
    expect(layers.find((l) => l.querySelector('[data-testid="day-2026-08-05"]'))!.classList.contains('px-note-layer--out')).toBe(false);
  });

  it('renders one layer when nothing is leaving', () => {
    const { container } = render(view('2026-08-05'));
    expect(container.querySelectorAll('.px-note-layer')).toHaveLength(1);
    expect(container.querySelectorAll('.px-note-layer--out')).toHaveLength(0);
  });

  it('MOVES the leaving panel rather than rebuilding it', () => {
    // The sharp edge. The outgoing layer changes position in the child list, and
    // React only reuses an instance across a move if the keys match. Get that
    // wrong and every day change remounts an entire editor — TipTap, save timers
    // and all — purely to fade a copy of it out.
    vi.useFakeTimers();
    const counted = (day: string) =>
      createElement(NoteSwap, { swapKey: day }, createElement(Counted, { key: day, day }));

    const { rerender } = render(counted('2026-08-05'));
    expect(mounted).toEqual(['2026-08-05']);

    act(() => { rerender(counted('2026-08-06')); });
    // the incoming mounts; the outgoing must NOT mount a second time
    expect(mounted).toEqual(['2026-08-05', '2026-08-06']);

    act(() => { vi.advanceTimersByTime(120); });
    expect(mounted).toEqual(['2026-08-05', '2026-08-06']);
  });
});

describe('NoteSwap height animation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (Element.prototype as { animate?: unknown }).animate;
  });

  function installAnimateMock() {
    const calls: { keyframes: unknown; options: unknown; anim: { cancel: ReturnType<typeof vi.fn>; onfinish: null | (() => void); oncancel: null | (() => void) } }[] = [];
    (Element.prototype as unknown as { animate: unknown }).animate = function (keyframes: unknown, options: unknown) {
      const anim = {
        cancel: vi.fn(() => {
          anim.oncancel?.();
        }),
        onfinish: null as null | (() => void),
        oncancel: null as null | (() => void),
      };
      calls.push({ keyframes, options, anim });
      return anim;
    };
    return calls;
  }

  it('animates height when switching between days of different heights', () => {
    vi.useFakeTimers();
    const calls = installAnimateMock();
    const heights: Record<string, number> = { '2026-08-05': 420, '2026-08-06': 180 };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const dayEl = this.querySelector('[data-testid^="day-"]');
      const day = dayEl?.getAttribute('data-testid')?.replace('day-', '') ?? '';
      const h = heights[day] ?? 0;
      return { top: 0, left: 0, right: 300, bottom: h, width: 300, height: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    const { container, rerender } = render(view('2026-08-05'));
    expect(calls).toHaveLength(0);

    // Stub getBoundingClientRect so wrap measures incoming height (180px) while
    // skipping the outgoing absolute layer (data-note-ghost).
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const target = this.classList.contains('px-note-swap')
        ? this.querySelector('.px-note-layer:not([data-note-ghost]) [data-testid^="day-"]')
        : this.querySelector('[data-testid^="day-"]');
      const day = target?.getAttribute('data-testid')?.replace('day-', '') ?? '';
      const h = heights[day] ?? 0;
      return { top: 0, left: 0, right: 300, bottom: h, width: 300, height: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    act(() => { rerender(view('2026-08-06')); });
    const wrap = container.querySelector('.px-note-swap')!;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.keyframes).toEqual([{ height: '420px' }, { height: '180px' }]);
    expect(wrap.classList.contains('px-note-swap--anim')).toBe(true);

    act(() => { calls[0]!.anim.onfinish?.(); });
    expect(wrap.classList.contains('px-note-swap--anim')).toBe(false);
  });

  it('takes the new height at once when told not to glide', () => {
    const calls = installAnimateMock();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const h = this.querySelector('.px-note-layer:not([data-note-ghost]) [data-testid="day-2026-08-05"]') ? 420 : 180;
      return { top: 0, left: 0, right: 300, bottom: h, width: 300, height: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    const still = (day: string) => createElement(NoteSwap, { swapKey: day, glide: false }, createElement(Day, { key: day, day }));

    const { container, rerender } = render(still('2026-08-05'));
    act(() => { rerender(still('2026-08-06')); });
    expect(calls).toHaveLength(0);
    // the day on its way out is cut at the card's new edge
    expect(container.querySelector('.px-note-swap')!.classList.contains('px-note-swap--clip')).toBe(true);
  });

  it('skips height animation when prefers-reduced-motion: reduce is active', () => {
    const calls = installAnimateMock();
    const prevMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const target = this.classList.contains('px-note-swap')
          ? this.querySelector('.px-note-layer:not([data-note-ghost]) [data-testid^="day-"]')
          : this.querySelector('[data-testid^="day-"]');
        const day = target?.getAttribute('data-testid')?.replace('day-', '') ?? '';
        const h = day === '2026-08-05' ? 420 : 180;
        return { top: 0, left: 0, right: 300, bottom: h, width: 300, height: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      });

      const { container, rerender } = render(view('2026-08-05'));
      act(() => { rerender(view('2026-08-06')); });
      expect(calls).toHaveLength(0);
      expect(container.querySelector('.px-note-swap')!.classList.contains('px-note-swap--anim')).toBe(false);
    } finally {
      window.matchMedia = prevMatchMedia;
    }
  });
});
