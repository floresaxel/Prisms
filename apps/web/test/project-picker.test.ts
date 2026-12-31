// @vitest-environment jsdom
/**
 * The project dropdown (capture bar, Inbox rows): scrolling its own list keeps it
 * open, however far; the page moving, or a click elsewhere, closes it. Too low on
 * the page to fit under its trigger, it opens upward.
 */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POP_EXIT_MS, ProjectPicker } from '../src/components/ProjectPicker';

const groups = [{ vision: null, rows: Array.from({ length: 30 }, (_, i) => ({ target: { id: `p${i}`, title: `Project ${i}`, type: 'project' as const }, project: null })) }];

function open() {
  render(
    createElement(
      'div',
      null,
      createElement('div', { 'data-testid': 'page' }),
      createElement(ProjectPicker, { groups, value: '', onChange: () => undefined, testId: 'pp', none: { label: 'Unassigned' } }),
    ),
  );
  fireEvent.click(screen.getByTestId('pp'));
  return screen.getByRole('listbox');
}

afterEach(cleanup);

describe('the project dropdown', () => {
  it('stays open while its own list scrolls, down to the bottom and back up', () => {
    const list = open();
    for (const top of [40, 400, 10_000, 200, 0]) {
      list.scrollTop = top;
      fireEvent.scroll(list);
      expect(screen.queryByRole('listbox')).not.toBeNull();
    }
    // …and scrolling one of the options' own descendants counts the same
    fireEvent.scroll(screen.getByTestId('pp-opt-p3'));
    expect(screen.queryByRole('listbox')).not.toBeNull();
  });

  it('closes when the page scrolls', () => {
    open();
    fireEvent.scroll(screen.getByTestId('page'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  describe('which way it opens', () => {
    // jsdom lays nothing out: the trigger's rect and the popover's height are set by
    // hand. The window is jsdom's 768 px tall.
    let popHeight = 270;
    const realOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains('px-ppick-pop') ? popHeight : 0;
        },
      });
    });
    afterEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realOffsetHeight);
      vi.restoreAllMocks();
    });

    function openAt(top: number, height = popHeight) {
      popHeight = height;
      render(createElement(ProjectPicker, { groups, value: '', onChange: () => undefined, testId: 'pp' }));
      const trigger = screen.getByTestId('pp');
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 30, left: 100, right: 340, width: 240, height: 30, x: 100, y: top, toJSON: () => ({}) } as DOMRect);
      fireEvent.click(trigger);
      return document.querySelector('.px-ppick-pop') as HTMLElement;
    }

    it('opens downward when it fits under its trigger', () => {
      const pop = openAt(100);
      expect(pop.dataset.side).toBe('down');
      expect(pop.style.top).toBe('134px');
      expect(pop.style.bottom).toBe('');
    });

    it('opens upward when it sits too low on the page', () => {
      const pop = openAt(700);
      expect(pop.dataset.side).toBe('up');
      expect(pop.style.bottom).toBe(`${768 - 700 + 4}px`); // its bottom edge 4 px over the trigger
      expect(pop.style.top).toBe('');
      expect(pop.style.maxHeight).toBe(''); // there is room for all of it
    });

    it('near the bottom, a short list stays below as long as it still fits', () => {
      const pop = openAt(690, 40); // 768 − 720 − 4 − 8 = 36 px under it… too little for 40
      expect(pop.dataset.side).toBe('up');
      cleanup();
      const pop2 = openAt(680, 40); // 768 − 710 − 12 = 46 px: fits
      expect(pop2.dataset.side).toBe('down');
    });

    it('takes the roomier side and scrolls when it fits neither', () => {
      const up = openAt(560, 600); // 548 px above, 166 below → up, capped at 548
      expect(up.dataset.side).toBe('up');
      expect(up.style.maxHeight).toBe('548px');
      cleanup();
      const down = openAt(300, 600); // 288 above, 426 below → down, capped at 426
      expect(down.dataset.side).toBe('down');
      expect(down.style.maxHeight).toBe('426px');
    });
  });

  it('closes on a click outside, and on Escape', () => {
    open();
    fireEvent.pointerDown(screen.getByTestId('page'));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByTestId('pp'));
    expect(screen.queryByRole('listbox')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  describe('grow/shrink animation and keyboard navigation', () => {
    const realMatchMedia = window.matchMedia;
    function stubMotion(reduce: boolean) {
      window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q })) as unknown as typeof window.matchMedia;
    }

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      window.matchMedia = realMatchMedia;
      vi.restoreAllMocks();
    });

    it('stays mounted while shrinking closed, inert, then unmounts after POP_EXIT_MS', () => {
      stubMotion(false);
      render(
        createElement(
          'div',
          null,
          createElement('div', { 'data-testid': 'page' }),
          createElement(ProjectPicker, { groups, value: '', onChange: () => undefined, testId: 'pp', variant: 'field' }),
        ),
      );
      fireEvent.click(screen.getByTestId('pp'));
      const pop = document.querySelector('.px-ppick-pop') as HTMLElement;
      expect(pop.dataset.state).toBe('open');
      expect(pop.dataset.side).toBe('down');
      expect(pop.dataset.align).toBe('start');
      expect(pop.classList.contains('px-ppick-pop--out')).toBe(false);
      expect(pop.hasAttribute('inert')).toBe(false);

      fireEvent.pointerDown(screen.getByTestId('page'));
      expect(pop.dataset.state).toBe('closing');
      expect(pop.dataset.side).toBe('down');
      expect(pop.classList.contains('px-ppick-pop--out')).toBe(true);
      expect(pop.hasAttribute('inert')).toBe(true);
      expect(pop.getAttribute('aria-hidden')).toBe('true');

      act(() => {
        vi.advanceTimersByTime(POP_EXIT_MS);
      });
      expect(document.querySelector('.px-ppick-pop')).toBeNull();
    });

    it('reopens cleanly in the middle of shrinking closed', () => {
      stubMotion(false);
      render(
        createElement(
          'div',
          null,
          createElement('div', { 'data-testid': 'page' }),
          createElement(ProjectPicker, { groups, value: '', onChange: () => undefined, testId: 'pp' }),
        ),
      );
      fireEvent.click(screen.getByTestId('pp'));
      fireEvent.pointerDown(screen.getByTestId('page'));
      act(() => {
        vi.advanceTimersByTime(POP_EXIT_MS / 2);
      });
      fireEvent.click(screen.getByTestId('pp'));
      act(() => {
        vi.advanceTimersByTime(POP_EXIT_MS * 2);
      });
      const pop = document.querySelector('.px-ppick-pop') as HTMLElement;
      expect(pop).not.toBeNull();
      expect(pop.dataset.state).toBe('open');
      expect(pop.classList.contains('px-ppick-pop--out')).toBe(false);
      expect(pop.hasAttribute('inert')).toBe(false);
    });

    it('unmounts immediately under prefers-reduced-motion: reduce', () => {
      stubMotion(true);
      render(
        createElement(
          'div',
          null,
          createElement('div', { 'data-testid': 'page' }),
          createElement(ProjectPicker, { groups, value: '', onChange: () => undefined, testId: 'pp' }),
        ),
      );
      fireEvent.click(screen.getByTestId('pp'));
      expect(document.querySelector('.px-ppick-pop')).not.toBeNull();
      fireEvent.pointerDown(screen.getByTestId('page'));
      expect(document.querySelector('.px-ppick-pop')).toBeNull();
    });

    it('opens on an arrow key, moves with ArrowDown/ArrowUp/Home/End, and restores focus on Escape', () => {
      stubMotion(true);
      render(createElement(ProjectPicker, { groups: [{ vision: null, rows: groups[0]!.rows.slice(0, 3) }], value: 'p1', onChange: () => undefined, testId: 'pp' }));
      const trigger = screen.getByTestId('pp');
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      const listbox = screen.getByRole('listbox');
      expect(document.activeElement).toBe(listbox);
      const lit = () => document.getElementById(listbox.getAttribute('aria-activedescendant')!)!.dataset.testid;
      expect(lit()).toBe('pp-opt-p1');
      for (const [key, at] of [['ArrowDown', 'p2'], ['Home', 'p0'], ['End', 'p2'], ['ArrowUp', 'p1']] as const) {
        fireEvent.keyDown(listbox, { key });
        expect(lit()).toBe(`pp-opt-${at}`);
      }
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(document.activeElement).toBe(trigger);
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    it('traps wheel scroll at the top and bottom of its own list without scrolling the page', () => {
      stubMotion(true);
      render(
        createElement(
          'div',
          { 'data-testid': 'content', style: { overflowY: 'auto' } },
          createElement(ProjectPicker, { groups, value: '', onChange: () => undefined, testId: 'pp' }),
        ),
      );
      const content = screen.getByTestId('content');
      Object.defineProperty(content, 'clientHeight', { configurable: true, value: 400 });
      Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 1200 });
      content.scrollTop = 200;

      fireEvent.click(screen.getByTestId('pp'));
      const list = document.querySelector('.px-ppl-scroll > .px-td-fade-in') as HTMLElement;
      Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
      Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 600 });

      // At top, wheeling up is trapped
      list.scrollTop = 0;
      const up = new WheelEvent('wheel', { deltaY: -80, cancelable: true, bubbles: true });
      list.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(true);
      expect(content.scrollTop).toBe(200);

      // In the middle, wheeling is not prevented (native menu scroll runs)
      list.scrollTop = 100;
      const mid = new WheelEvent('wheel', { deltaY: 80, cancelable: true, bubbles: true });
      list.dispatchEvent(mid);
      expect(mid.defaultPrevented).toBe(false);

      // At bottom, wheeling down is trapped
      list.scrollTop = 400;
      const down = new WheelEvent('wheel', { deltaY: 80, cancelable: true, bubbles: true });
      list.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      expect(content.scrollTop).toBe(200);
    });
  });
});
