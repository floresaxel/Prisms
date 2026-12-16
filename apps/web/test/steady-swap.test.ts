// @vitest-environment jsdom
/**
 * What a swap leaves alone (steadySwap.ts): an element that is exactly the same
 * before and after a tab or page switch, in the same place, gets its own view
 * transition name for the swap (so it is drawn live, unanimated) and a hole in
 * the outgoing snapshot; everything else swaps as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { swapPage } from '../src/components/pageSwap';
import { keepSteady, releaseSteady, scanSteady, type SteadyRoot } from '../src/components/steadySwap';
import { swapTab } from '../src/components/tabSwap';

type VTDoc = Document & { startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> } };

const realMatchMedia = window.matchMedia;
const realRect = Element.prototype.getBoundingClientRect;
const realCSS = (globalThis as { CSS?: unknown }).CSS;

/** Boxes come from `data-r="left,top,width,height"`, so a test lays the page out by hand. */
function rectFromData(this: Element): DOMRect {
  const r = this.getAttribute('data-r');
  const [left, top, width, height] = r ? r.split(',').map(Number) : [0, 0, 0, 0];
  return { left, top, width, height, right: left! + width!, bottom: top! + height!, x: left, y: top, toJSON() {} } as DOMRect;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = ((q: string) => ({ matches: false, media: q })) as unknown as typeof window.matchMedia;
  Element.prototype.getBoundingClientRect = rectFromData;
  (globalThis as { CSS?: unknown }).CSS = { supports: () => true };
});

afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
  Element.prototype.getBoundingClientRect = realRect;
  (globalThis as { CSS?: unknown }).CSS = realCSS;
  delete (document as VTDoc).startViewTransition;
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.body.innerHTML = '';
});

function rootFor(el: HTMLElement): SteadyRoot {
  return { el, holesVar: '--t-holes', keepClass: 't-keep', bounds: () => ({ top: -Infinity, left: -Infinity, right: Infinity, bottom: Infinity }) };
}

const PANEL = '<div id="panel" data-r="100,50,600,400">';

describe('scanSteady + keepSteady', () => {
  it('keeps what is the same in the same place, cuts its hole, and leaves the rest to swap', () => {
    document.body.innerHTML = `${PANEL}<div class="head" data-r="100,50,600,40">Today <b>3</b></div><ul data-r="100,100,600,200"><li data-r="100,100,600,40">Old row</li></ul></div>`;
    const panel = document.getElementById('panel')!;
    const scan = scanSteady([rootFor(panel)]);

    // the new tab: new nodes, same header, different list
    panel.innerHTML = '<div class="head" data-r="100,50,600,40">Today <b>3</b></div><ul data-r="100,100,600,200"><li data-r="100,100,600,40">New row</li></ul>';
    const keep = keepSteady(scan);
    const head = panel.querySelector('.head') as HTMLElement;
    expect(keep.kept).toEqual([head]);
    expect(head.style.getPropertyValue('view-transition-name')).toBe('px-keep-0');
    expect(head.style.getPropertyValue('view-transition-class')).toBe('px-keep');
    expect(panel.querySelector('ul')!.style.getPropertyValue('view-transition-name')).toBe('');
    // the hole sits where the header was, relative to the old panel's box
    expect(document.documentElement.style.getPropertyValue('--t-holes')).toBe(
      'path(evenodd, "M-100000 -100000H100000V100000H-100000ZM0 0h600v40h-600Z")',
    );

    releaseSteady(keep);
    expect(head.style.getPropertyValue('view-transition-name')).toBe('');
    expect(head.style.getPropertyValue('view-transition-class')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--t-holes')).toBe('');
  });

  it('does not keep the same thing in another place, or changed text', () => {
    document.body.innerHTML = `${PANEL}<div class="a" data-r="100,50,600,40">Same</div><div class="b" data-r="100,90,600,40">Before</div></div>`;
    const panel = document.getElementById('panel')!;
    const scan = scanSteady([rootFor(panel)]);
    panel.innerHTML = '<div class="a" data-r="100,60,600,40">Same</div><div class="b" data-r="100,90,600,40">After</div>';
    expect(keepSteady(scan).kept).toEqual([]);
  });

  it('ignores the ids React makes up on each mount', () => {
    document.body.innerHTML = `${PANEL}<label for="«r1»" data-r="100,50,200,20">Name</label><input id="«r1»" aria-describedby="«r2»" data-r="300,50,200,20"><p data-r="100,80,600,20">Old</p></div>`;
    const panel = document.getElementById('panel')!;
    const scan = scanSteady([rootFor(panel)]);
    panel.innerHTML = '<label for="«r7»" data-r="100,50,200,20">Name</label><input id="«r7»" aria-describedby="«r8»" data-r="300,50,200,20"><p data-r="100,80,600,20">New</p>';
    expect(keepSteady(scan).kept.map((el) => el.tagName)).toEqual(['LABEL', 'INPUT']);
  });

  it('lets an element over a painted backdrop go with it', () => {
    document.body.innerHTML = `${PANEL}<div class="card" style="background: rgb(255, 255, 255)" data-r="100,50,600,200"><h3 data-r="110,60,580,30">Card</h3><p data-r="110,100,580,30">Old</p></div></div>`;
    const panel = document.getElementById('panel')!;
    const scan = scanSteady([rootFor(panel)]);
    panel.innerHTML = '<div class="card" style="background: rgb(255, 255, 255)" data-r="100,50,600,200"><h3 data-r="110,60,580,30">Card</h3><p data-r="110,100,580,30">New</p></div>';
    // the card changed and will fade: its title fades with it rather than leave a hole in it
    expect(keepSteady(scan).kept).toEqual([]);
  });

  it('marks a whole area that did not change, and names nothing in it', () => {
    document.body.innerHTML = `${PANEL}<div data-r="100,50,600,40">Same</div></div>`;
    const panel = document.getElementById('panel')!;
    const scan = scanSteady([rootFor(panel)]);
    panel.innerHTML = '<div data-r="100,50,600,40">Same</div>';
    const keep = keepSteady(scan);
    expect(keep.kept).toEqual([]);
    expect(document.documentElement.classList.contains('t-keep')).toBe(true);
    releaseSteady(keep);
    expect(document.documentElement.classList.contains('t-keep')).toBe(false);
  });

  it('keeps nothing where the browser cannot give an element its own transition class', () => {
    (globalThis as { CSS?: unknown }).CSS = { supports: () => false };
    document.body.innerHTML = `${PANEL}<div data-r="100,50,600,40">Same</div></div>`;
    expect(scanSteady([rootFor(document.getElementById('panel')!)])).toBeNull();
  });
});

describe('swaps keep what is the same', () => {
  it('a tab swap names the unchanged header for the transition, then takes the name off', async () => {
    document.body.innerHTML = `${PANEL}<div class="head" data-r="100,50,600,40">Open</div><p data-r="100,100,600,40">By date</p></div>`;
    const panel = document.getElementById('panel')!;
    let during: string | null = null;
    (document as VTDoc).startViewTransition = (cb) => ({
      finished: Promise.resolve(cb()).then(() => {
        during = (panel.querySelector('.head') as HTMLElement).style.getPropertyValue('view-transition-name');
      }),
    });
    swapTab(panel, () => {
      panel.innerHTML = '<div class="head" data-r="100,50,600,40">Open</div><p data-r="100,100,600,40">By project</p>';
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(during).toBe('px-keep-0');
    expect((panel.querySelector('.head') as HTMLElement).style.getPropertyValue('view-transition-name')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--px-tab-holes')).toBe('');
  });

  it('a warm page swap runs as a view transition, commits inside it, and keeps the unchanged part', async () => {
    document.body.innerHTML = '<div id="px-page" data-r="100,60,800,700"><div class="bar" data-r="100,60,800,40">Shared</div><main data-r="100,110,800,500">Old screen</main></div>';
    const page = document.getElementById('px-page')!;
    let during: { name: string; cls: boolean } | null = null;
    (document as VTDoc).startViewTransition = (cb) => ({
      finished: Promise.resolve(cb()).then(() => {
        during = {
          name: (page.querySelector('.bar') as HTMLElement).style.getPropertyValue('view-transition-name'),
          cls: document.documentElement.classList.contains('px-vt-page'),
        };
      }),
    });
    const commit = vi.fn(() => {
      page.innerHTML = '<div class="bar" data-r="100,60,800,40">Shared</div><main data-r="100,110,800,500">New screen</main>';
    });
    await swapPage(page, Promise.resolve(), () => true, commit, { instant: true });
    expect(commit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(during).toEqual({ name: 'px-keep-0', cls: true });
    // nothing left behind, and none of the CSS swap's classes were used
    expect(page.style.getPropertyValue('view-transition-name')).toBe('');
    expect(document.documentElement.classList.contains('px-vt-page')).toBe(false);
    expect(page.className).toBe('');
  });
});
