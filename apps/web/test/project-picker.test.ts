// @vitest-environment jsdom
/**
 * The project dropdown (capture bar, Inbox rows): scrolling its own list keeps it
 * open, however far; the page moving, or a click elsewhere, closes it. Too low on
 * the page to fit under its trigger, it opens upward.
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectPicker } from '../src/components/ProjectPicker';

const targets = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, title: `Project ${i}`, type: 'project' as const }));

function open() {
  render(
    createElement(
      'div',
      null,
      createElement('div', { 'data-testid': 'page' }),
      createElement(ProjectPicker, { targets, value: '', onChange: () => undefined, testId: 'pp', noneLabel: 'Inbox — assign later' }),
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
      render(createElement(ProjectPicker, { targets, value: '', onChange: () => undefined, testId: 'pp' }));
      const trigger = screen.getByTestId('pp');
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 30, left: 100, right: 340, width: 240, height: 30, x: 100, y: top, toJSON: () => ({}) } as DOMRect);
      fireEvent.click(trigger);
      return screen.getByRole('listbox');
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
      const up = openAt(400, 600); // 388 px above, 326 below → up, capped at 388
      expect(up.dataset.side).toBe('up');
      expect(up.style.maxHeight).toBe('388px');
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
});
