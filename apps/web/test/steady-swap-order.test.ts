// @vitest-environment jsdom
/**
 * A swap measures the whole of the new content before it writes anything: a name or a
 * variable set in between would have the page's styles worked out again for the next measure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keepSteady, scanSteady, type SteadyRoot } from '../src/components/steadySwap';

const realRect = Element.prototype.getBoundingClientRect;
const realCSS = (globalThis as { CSS?: unknown }).CSS;
let log: string[] = [];

beforeEach(() => {
  log = [];
  Element.prototype.getBoundingClientRect = function (this: Element) {
    log.push('read');
    const [left = 0, top = 0, width = 0, height = 0] = (this.getAttribute('data-r') ?? '').split(',').map(Number);
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} } as DOMRect;
  };
  (globalThis as { CSS?: unknown }).CSS = { supports: () => true };
});
afterEach(() => {
  vi.restoreAllMocks();
  Element.prototype.getBoundingClientRect = realRect;
  (globalThis as { CSS?: unknown }).CSS = realCSS;
  document.documentElement.removeAttribute('style');
  document.documentElement.className = '';
  document.body.innerHTML = '';
});

const root = (id: string): SteadyRoot => ({ el: document.getElementById(id)!, holesVar: `--${id}-holes`, keepClass: `${id}-keep`, bounds: () => ({ top: 0, left: 0, right: 900, bottom: 900 }) });

describe('keepSteady', () => {
  it('reads nothing after its first write, across every area of the swap', () => {
    const head = (i: number) => `<div class="h${i}" data-r="0,${i * 40},600,40">Same ${i}</div>`;
    document.body.innerHTML = `<div id="one" data-r="0,0,600,400">${[0, 1, 2].map(head).join('')}<p data-r="0,300,600,40">Old</p></div><div id="two" data-r="0,400,600,40"><b data-r="0,400,60,40">Same</b></div>`;
    const scan = scanSteady([root('one'), root('two')]);
    document.getElementById('one')!.innerHTML = `${[0, 1, 2].map(head).join('')}<p data-r="0,300,600,40">New</p>`;

    const style = CSSStyleDeclaration.prototype.setProperty;
    vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function (this: CSSStyleDeclaration, ...a: Parameters<typeof style>) {
      log.push('write');
      return style.apply(this, a);
    });
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((...a) => {
      log.push('read');
      return computed(...a);
    });
    log = [];
    const keep = keepSteady(scan);
    expect(keep.kept.map((el) => [el.className, el.style.getPropertyValue('view-transition-name')])).toEqual([
      ['h0', 'px-keep-0'],
      ['h1', 'px-keep-1'],
      ['h2', 'px-keep-2'],
    ]);
    expect(document.documentElement.classList.contains('two-keep')).toBe(true); // the area that did not change
    expect(log.filter((x) => x === 'write').length).toBeGreaterThan(0);
    expect(log.lastIndexOf('read')).toBeLessThan(log.indexOf('write'));
  });
});