// @vitest-environment jsdom
/**
 * Scroll handoff at top/bottom of scrollable lists (scroll-handoff.ts,
 * ScrollRows.tsx): once a scrollable page list reaches scrollTop === 0
 * (scrolling up) or its bottom (scrolling down), continued wheel/touch
 * scrolling hands off to scroll the enclosing page container (`.px-content`)
 * instead of getting trapped.
 */
import { createElement } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ScrollRows } from '../src/components/ScrollRows';
import { attachScrollHandoff } from '../src/scroll-handoff';

function setMetrics(el: HTMLElement, m: { scrollTop?: number; clientHeight: number; scrollHeight: number }) {
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: m.clientHeight });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: m.scrollHeight });
  if (m.scrollTop !== undefined) el.scrollTop = m.scrollTop;
}

afterEach(cleanup);

describe('ScrollRows boundary scroll handoff', () => {
  function mountList() {
    render(
      createElement(
        'div',
        { className: 'px-content', 'data-testid': 'page', style: { overflowY: 'auto' } },
        createElement(
          ScrollRows,
          { testId: 'list', maxRows: 5 },
          Array.from({ length: 15 }, (_, i) => createElement('li', { key: i, className: 'px-trow' }, `Row ${i}`)),
        ),
      ),
    );
    const page = screen.getByTestId('page');
    const list = screen.getByTestId('list');
    setMetrics(page, { scrollTop: 300, clientHeight: 500, scrollHeight: 1500 });
    setMetrics(list, { scrollTop: 0, clientHeight: 200, scrollHeight: 600 });
    return { page, list };
  }

  it('hands off wheel scrolling UP to the page when the list is at scrollTop === 0', () => {
    const { page, list } = mountList();
    const ev = new WheelEvent('wheel', { deltaY: -90, cancelable: true, bubbles: true });
    list.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(210);
  });

  it('hands off wheel scrolling DOWN to the page when the list reaches its bottom', () => {
    const { page, list } = mountList();
    list.scrollTop = 400; // max = 600 - 200
    const ev = new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true });
    list.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(420);
  });

  it('carries excess delta into the page when a single wheel tick crosses an end', () => {
    const { page, list } = mountList();
    list.scrollTop = 380; // 20px from bottom
    const ev = new WheelEvent('wheel', { deltaY: 100, cancelable: true, bubbles: true });
    list.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(list.scrollTop).toBe(400);
    expect(page.scrollTop).toBe(380); // 300 + (100 - 20)
  });

  it('does not hijack wheel scrolling while the list still has room inside itself', () => {
    const { page, list } = mountList();
    list.scrollTop = 150;
    const ev = new WheelEvent('wheel', { deltaY: 60, cancelable: true, bubbles: true });
    list.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(page.scrollTop).toBe(300);
  });

  it('hands off touch dragging at top and bottom to the page', () => {
    const { page, list } = mountList();
    const touchEvt = (type: string, clientY: number) => {
      const e = new Event(type, { cancelable: true, bubbles: true }) as TouchEvent;
      Object.defineProperty(e, 'touches', { value: [{ clientY }] });
      return e;
    };

    // At top, dragging finger downward (scrolling up) scrolls the page up
    list.scrollTop = 0;
    list.dispatchEvent(touchEvt('touchstart', 200));
    const moveUp = touchEvt('touchmove', 260); // dy = -60
    list.dispatchEvent(moveUp);
    expect(moveUp.defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(240);

    // At bottom, dragging finger upward (scrolling down) scrolls the page down
    list.scrollTop = 400;
    list.dispatchEvent(touchEvt('touchstart', 260));
    const moveDown = touchEvt('touchmove', 180); // dy = +80
    list.dispatchEvent(moveDown);
    expect(moveDown.defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(320);
  });

  it('steps aside when glass mode is self-managing scroll', () => {
    const page = document.createElement('div');
    page.style.overflowY = 'auto';
    const list = document.createElement('ul');
    page.appendChild(list);
    document.body.appendChild(page);
    setMetrics(page, { scrollTop: 100, clientHeight: 400, scrollHeight: 1200 });
    setMetrics(list, { scrollTop: 0, clientHeight: 200, scrollHeight: 600 });

    const stop = attachScrollHandoff(list, () => true);
    const ev = new WheelEvent('wheel', { deltaY: -80, cancelable: true, bubbles: true });
    list.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(page.scrollTop).toBe(100);
    stop();
  });
});
