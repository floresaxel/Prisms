// @vitest-environment jsdom
/**
 * Page & tab blur swaps (pageSwap.ts, tabSwap.ts, readiness.ts): blur-in waits
 * briefly until the incoming screen/tab's readiness holds settle and layout
 * frames run (bounded by a short safety timeout), so pages blur in already
 * rendered instead of streaming elements top-to-bottom.
 */
import { createElement, useState } from 'react';

import { createReadinessGate, ReadinessProvider, useHoldReady } from '@prisms/ui';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdPage, PAGE_OUT_MS, revealPage, swapPage } from '../src/components/pageSwap';
import { swapTab, TAB_SETTLE_MAX_MS } from '../src/components/tabSwap';

const realMatchMedia = window.matchMedia;
function stubMotion(reduce: boolean) {
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.useFakeTimers();
  stubMotion(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
  delete (document as Document & { startViewTransition?: unknown }).startViewTransition;
  document.documentElement.className = '';
  document.body.innerHTML = '';
});

describe('ReadinessGate + useHoldReady', () => {
  it('tracks active holds, resolves when all release, and caps at maxWaitMs', async () => {
    const gate = createReadinessGate();
    expect(gate.pending()).toBe(0);

    const relA = gate.hold();
    const relB = gate.hold();
    expect(gate.pending()).toBe(2);

    let settled = false;
    const p = gate.whenReady(500).then(() => {
      settled = true;
    });

    relA();
    relA(); // idempotent
    expect(gate.pending()).toBe(1);
    await Promise.resolve();
    expect(settled).toBe(false);

    relB();
    expect(gate.pending()).toBe(0);
    await p;
    expect(settled).toBe(true);

    // Stuck hold still resolves at safety timeout
    const stuck = gate.hold();
    let timedOut = false;
    const p2 = gate.whenReady(120).then(() => {
      timedOut = true;
    });
    await vi.advanceTimersByTimeAsync(119);
    expect(timedOut).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p2;
    expect(timedOut).toBe(true);
    stuck();
  });

  it('registers holds via useHoldReady in layout phase and releases on update/unmount', () => {
    const gate = createReadinessGate();
    let setBusy!: (b: boolean) => void;
    function Child() {
      const [busy, _setBusy] = useState(true);
      setBusy = _setBusy;
      useHoldReady(busy);
      return createElement('div', null, busy ? 'loading' : 'ready');
    }
    const { unmount } = render(createElement(ReadinessProvider, { gate, children: createElement(Child) }));
    expect(gate.pending()).toBe(1);

    act(() => setBusy(false));
    expect(gate.pending()).toBe(0);

    act(() => setBusy(true));
    expect(gate.pending()).toBe(1);
    unmount();
    expect(gate.pending()).toBe(0);
  });
});

describe('pageSwap', () => {
  it('holds blurred after commit until the readiness gate settles, then blurs in', async () => {
    const page = document.createElement('div');
    document.body.appendChild(page);
    const gate = createReadinessGate();
    let release!: () => void;

    const p = swapPage(
      page,
      Promise.resolve(),
      () => true,
      () => {
        // Incoming screen registers a cold read during commit
        release = gate.hold();
      },
      { gate, settleMaxMs: 300 },
    );

    expect(page.classList.contains('px-page--out')).toBe(true);

    // Finish out phase: commits and enters hold state (NOT yet px-page--in)
    await vi.advanceTimersByTimeAsync(PAGE_OUT_MS);
    expect(page.classList.contains('px-page--out')).toBe(false);
    expect(page.classList.contains('px-page--hold')).toBe(true);
    expect(page.classList.contains('px-page--in')).toBe(false);

    // Still held while cold read is pending (after 80ms)
    await vi.advanceTimersByTimeAsync(80);
    expect(page.classList.contains('px-page--hold')).toBe(true);
    expect(page.classList.contains('px-page--in')).toBe(false);

    // Read finishes -> after paint frame, hold drops and blur-in starts
    release();
    await vi.advanceTimersByTimeAsync(32);
    await p;
    expect(page.classList.contains('px-page--hold')).toBe(false);
    expect(page.classList.contains('px-page--in')).toBe(true);
  });

  it('never hangs: blurs in after settleMaxMs even if a hold never releases', async () => {
    const page = document.createElement('div');
    document.body.appendChild(page);
    const gate = createReadinessGate();

    const p = swapPage(
      page,
      Promise.resolve(),
      () => true,
      () => {
        gate.hold();
      },
      { gate, settleMaxMs: 200 },
    );

    await vi.advanceTimersByTimeAsync(PAGE_OUT_MS + 100);
    expect(page.classList.contains('px-page--hold')).toBe(true);

    await vi.advanceTimersByTimeAsync(150);
    await p;
    expect(page.classList.contains('px-page--hold')).toBe(false);
    expect(page.classList.contains('px-page--in')).toBe(true);
  });

  it('aborts cleanly if superseded during the settle phase', async () => {
    const page = document.createElement('div');
    document.body.appendChild(page);
    const gate = createReadinessGate();
    let current = true;
    let release!: () => void;

    const p = swapPage(
      page,
      Promise.resolve(),
      () => current,
      () => {
        release = gate.hold();
      },
      { gate, settleMaxMs: 300 },
    );

    await vi.advanceTimersByTimeAsync(PAGE_OUT_MS + 16);
    expect(page.classList.contains('px-page--hold')).toBe(true);
    current = false;
    release();
    await vi.advanceTimersByTimeAsync(40);
    await p;
    expect(page.classList.contains('px-page--in')).toBe(false);
  });

  it('skips motion under prefers-reduced-motion: reduce', async () => {
    stubMotion(true);
    const page = document.createElement('div');
    const commit = vi.fn();
    holdPage(page);
    expect(page.classList.contains('px-page--boot')).toBe(false);

    await swapPage(page, Promise.resolve(), () => true, commit);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(page.className).toBe('');
  });

  it('holdPage + revealPage transitions from boot hold into blur-in', () => {
    const page = document.createElement('div');
    holdPage(page);
    expect(page.classList.contains('px-page--boot')).toBe(true);
    revealPage(page);
    expect(page.classList.contains('px-page--boot')).toBe(false);
    expect(page.classList.contains('px-page--in')).toBe(true);
  });

  it('instant swap keeps the out motion, then blurs straight in when warm, and still holds on a cold gate', async () => {
    const page = document.createElement('div');
    document.body.appendChild(page);
    const gate = createReadinessGate();
    const commitWarm = vi.fn();

    // the out phase is the motion itself: it plays before the new screen commits
    const warm = swapPage(page, Promise.resolve(), () => true, commitWarm, { gate, instant: true });
    expect(page.classList.contains('px-page--out')).toBe(true);
    expect(commitWarm).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PAGE_OUT_MS);
    await warm;
    expect(commitWarm).toHaveBeenCalledTimes(1);
    // …and nothing to wait for after the commit: in at once, no settle frame
    expect(page.classList.contains('px-page--out')).toBe(false);
    expect(page.classList.contains('px-page--hold')).toBe(false);
    expect(page.classList.contains('px-page--in')).toBe(true);

    let release!: () => void;
    const cold = swapPage(
      page,
      Promise.resolve(),
      () => true,
      () => {
        release = gate.hold();
      },
      { gate, instant: true, settleMaxMs: 200 },
    );
    await vi.advanceTimersByTimeAsync(PAGE_OUT_MS);
    expect(page.classList.contains('px-page--out')).toBe(false);
    expect(page.classList.contains('px-page--hold')).toBe(true);

    release();
    await vi.advanceTimersByTimeAsync(40);
    await cold;
    expect(page.classList.contains('px-page--hold')).toBe(false);
    expect(page.classList.contains('px-page--in')).toBe(true);
  });
});

describe('tabSwap', () => {
  it('waits inside startViewTransition callback until gate settles before resolving snapshot', async () => {
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    const gate = createReadinessGate();
    let release!: () => void;
    let callbackDone = false;

    (document as Document & { startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> } }).startViewTransition = (cb) => {
      const p = Promise.resolve(cb()).then(() => {
        callbackDone = true;
      });
      return { finished: p };
    };

    swapTab(
      panel,
      () => {
        release = gate.hold();
      },
      { gate, settleMaxMs: TAB_SETTLE_MAX_MS },
    );

    expect(document.documentElement.classList.contains('px-vt-tab')).toBe(true);
    expect(panel.style.getPropertyValue('view-transition-name')).toBe('px-tabpanel');

    await vi.advanceTimersByTimeAsync(80);
    expect(callbackDone).toBe(false);

    release();
    await vi.advanceTimersByTimeAsync(40);
    expect(callbackDone).toBe(true);
    expect(document.documentElement.classList.contains('px-vt-tab')).toBe(false);
    expect(panel.style.getPropertyValue('view-transition-name')).toBe('');
  });

  it('settles inside the view transition without waiting for a frame — the browser draws none there', async () => {
    // Inside a view transition's update callback rendering is suppressed, so a
    // requestAnimationFrame never fires: waiting on one ran every swap out to its
    // 280 ms cap. Stand in for that with a rAF that never calls back.
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (() => 0) as unknown as typeof window.requestAnimationFrame;
    try {
      const panel = document.createElement('div');
      document.body.appendChild(panel);
      const gate = createReadinessGate();
      let callbackDone = false;
      (document as Document & { startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> } }).startViewTransition = (cb) => ({
        finished: Promise.resolve(cb()).then(() => {
          callbackDone = true;
        }),
      });
      const update = vi.fn();
      swapTab(panel, update, { gate, settleMaxMs: TAB_SETTLE_MAX_MS });
      expect(update).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5);
      expect(callbackDone).toBe(true);
    } finally {
      window.requestAnimationFrame = raf;
    }
  });

  it('on a scrolled page, keeps the snapshots under the frozen header and the outgoing one in place', async () => {
    // a scroll box (42–600) with a frozen header down to 145 and the panel scrolled under it
    document.body.innerHTML = '<div id="box" style="overflow-x: auto; overflow-y: auto"><div class="px-tasks-top"></div><div id="panel"></div></div>';
    const panel = document.getElementById('panel') as HTMLElement;
    const at = (el: Element, left: number, top: number, right: number, bottom: number) => {
      el.getBoundingClientRect = () => ({ left, top, right, bottom }) as DOMRect;
    };
    at(document.getElementById('box') as HTMLElement, 211, 42, 1417, 600);
    at(document.querySelector('.px-tasks-top') as HTMLElement, 211, 42, 1417, 145);
    at(panel, 237, -77, 1137, 625);
    const root = document.documentElement;
    let during: { clip: string; dy: string } | null = null;

    (document as Document & { startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> } }).startViewTransition = (cb) => ({
      finished: Promise.resolve(cb()).then(() => {
        during = { clip: root.style.getPropertyValue('--px-tab-clip'), dy: root.style.getPropertyValue('--px-tab-dy') };
      }),
    });

    // the new tab is shorter: the scroll falls back 100px, carrying the panel down
    swapTab(panel, () => at(panel, 237, 23, 1137, 400));
    await vi.advanceTimersByTimeAsync(100);

    expect(during).toEqual({ clip: 'inset(122px -280px -200px -26px)', dy: '-100px' });
    // and nothing is left behind for the next transition
    expect(root.style.getPropertyValue('--px-tab-clip')).toBe('');
    expect(root.style.getPropertyValue('--px-tab-dy')).toBe('');
  });
  it('falls back to CSS hold + blur-in when startViewTransition is unavailable', async () => {
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    const gate = createReadinessGate();
    let release!: () => void;

    swapTab(
      panel,
      () => {
        release = gate.hold();
      },
      { gate, settleMaxMs: 200 },
    );

    expect(panel.classList.contains('px-tab--hold')).toBe(true);
    expect(panel.classList.contains('px-tab--in')).toBe(false);

    await vi.advanceTimersByTimeAsync(60);
    expect(panel.classList.contains('px-tab--hold')).toBe(true);

    release();
    await vi.advanceTimersByTimeAsync(40);
    expect(panel.classList.contains('px-tab--hold')).toBe(false);
    expect(panel.classList.contains('px-tab--in')).toBe(true);
  });

  it('runs synchronously under prefers-reduced-motion: reduce', () => {
    stubMotion(true);
    const panel = document.createElement('div');
    const update = vi.fn();
    swapTab(panel, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(panel.className).toBe('');
  });
});
