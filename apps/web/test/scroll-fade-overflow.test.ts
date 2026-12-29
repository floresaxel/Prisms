// @vitest-environment jsdom
/**
 * A list listens for the wheel and touch (in a way that holds up the browser's own
 * scrolling) only while it has something to scroll, and tells the glass when that
 * changes. Every list on the page is measured before any is written to.
 */
import { createElement, useRef } from 'react';

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useScrollFade } from '../src/components/useScrollFade';

const heights = new Map<string, { client: number; scroll: number }>();
let log: string[] = [];
const watched = new Set<Element>();

class FakeResizeObserver {
  observe = (el: Element) => void watched.add(el);
  unobserve = (el: Element) => void watched.delete(el);
  disconnect = () => watched.clear();
}

function List({ id, rows }: { id: string; rows: string[] }) {
  const card = useRef<HTMLDivElement>(null);
  const list = useScrollFade<HTMLUListElement>(72, card, { handoff: true });
  return createElement('div', { ref: card, 'data-testid': `${id}-card` }, createElement('ul', { ref: list, 'data-testid': id }, rows.map((r) => createElement('li', { key: r, 'data-testid': `${id}-${r}` }, r))));
}

/** How many of the listeners that hold scrolling up are on each list now. */
const held = new Map<EventTarget, number>();
const realAdd = EventTarget.prototype.addEventListener;
const realRemove = EventTarget.prototype.removeEventListener;

beforeEach(() => {
  heights.clear();
  held.clear();
  watched.clear();
  log = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: never[]) {
    if (type === 'wheel' || type === 'touchmove') held.set(this, (held.get(this) ?? 0) + 1);
    return (realAdd as (...a: unknown[]) => void).call(this, type, ...rest);
  } as typeof realAdd;
  EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, ...rest: never[]) {
    if (type === 'wheel' || type === 'touchmove') held.set(this, (held.get(this) ?? 0) - 1);
    return (realRemove as (...a: unknown[]) => void).call(this, type, ...rest);
  } as typeof realRemove;
  const of = (el: Element) => heights.get(el.getAttribute('data-testid') ?? '');
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return of(this)?.client ?? 0;
  });
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    if (of(this)) log.push(`read ${this.getAttribute('data-testid')}`);
    return of(this)?.scroll ?? 0;
  });
  const set = CSSStyleDeclaration.prototype.setProperty;
  vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function (this: CSSStyleDeclaration, ...a: Parameters<typeof set>) {
    if (a[0] === '--px-edge-len') log.push('write');
    return set.apply(this, a);
  });
});
afterEach(() => {
  cleanup();
  EventTarget.prototype.addEventListener = realAdd;
  EventTarget.prototype.removeEventListener = realRemove;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = async (rows: string[]) => {
  const view = render(createElement(List, { id: 'l', rows }));
  await act(async () => undefined);
  return async (next: string[], scroll: number) => {
    heights.set('l', { client: 200, scroll });
    view.rerender(createElement(List, { id: 'l', rows: next }));
    await act(async () => undefined);
  };
};

describe('a list that starts and stops having something to scroll', () => {
  it('listens only in between, and says so each time', async () => {
    heights.set('l', { client: 200, scroll: 200 });
    const change = await show(['a', 'b']);
    const list = screen.getByTestId('l');
    const heard: unknown[] = [];
    list.addEventListener('px-overflow', (e) => heard.push((e as CustomEvent).detail));
    expect(held.get(list)).toBe(0);
    expect(screen.getByTestId('l-card').getAttribute('data-fade')).toBe('off');

    await change(['a', 'b', 'c'], 600);
    expect(held.get(list)).toBe(2);
    expect(screen.getByTestId('l-card').hasAttribute('data-fade')).toBe(false);
    await change(['a'], 200);
    expect(held.get(list)).toBe(0);
    expect(heard).toEqual([{ overflows: true, by: 'rows' }, { overflows: false, by: 'rows' }]);
  });

  it('keeps watching a row that was moved, and stops with one that is gone', async () => {
    heights.set('l', { client: 200, scroll: 200 });
    const change = await show(['a', 'b', 'c']);
    const [a, b] = [screen.getByTestId('l-a'), screen.getByTestId('l-b')];
    await change(['c', 'a', 'd'], 200);
    expect(watched.has(a)).toBe(true);
    expect(watched.has(b)).toBe(false);
    expect(watched.has(screen.getByTestId('l-c'))).toBe(true);
    expect(watched.has(screen.getByTestId('l-d'))).toBe(true);
  });
});

describe('many lists at once', () => {
  it('are all measured before the first is written to', async () => {
    const ids = ['l1', 'l2', 'l3', 'l4'];
    for (const id of ids) heights.set(id, { client: 200, scroll: 900 });
    render(createElement('div', null, ids.map((id) => createElement(List, { key: id, id, rows: ['a'] }))));
    log = [];
    await act(async () => undefined);
    const first = log.indexOf('write');
    expect(log.slice(0, first)).toEqual(ids.map((id) => `read ${id}`));
    expect(log.slice(first)).toEqual(ids.map(() => 'write'));
  });
});