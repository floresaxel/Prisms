// @vitest-environment jsdom
/**
 * Many rows leaving at once (a filter picked, a list refilled): their ghosts all go
 * in before any is measured, all are measured before any starts to move, and those
 * that are done go together — so the list is laid out once, not once a row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROW_EXIT_MS, watchRowExits } from '../src/row-exit';

interface FakeAnim {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  playState: string;
}

let log: string[] = [];
let anims: { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions; anim: FakeAnim }[] = [];
let stop: () => void = () => {};
const realAnimate = Element.prototype.animate;
const realRect = Element.prototype.getBoundingClientRect;
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
  log = [];
  anims = [];
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    const anim: FakeAnim = { onfinish: null, oncancel: null, playState: 'running' };
    log.push('start');
    anims.push({ el: this, frames, opts, anim });
    return anim as unknown as Animation;
  }) as typeof Element.prototype.animate;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains('px-row-ghost')) log.push(`measure with ${document.querySelectorAll('.px-row-ghost').length} in`);
    return { height: 40, width: 300, top: 0, left: 0, right: 300, bottom: 40, x: 0, y: 0 } as DOMRect;
  };
});

afterEach(() => {
  stop();
  Element.prototype.animate = realAnimate;
  Element.prototype.getBoundingClientRect = realRect;
  document.body.innerHTML = '';
});

const setup = (n: number) => {
  document.body.innerHTML = `<div id="page"><ul>${Array.from({ length: n }, (_, i) => `<li class="px-trow" data-testid="row-${i}">Row ${i}</li>`).join('')}</ul></div>`;
  stop = watchRowExits(document.getElementById('page'));
  return document.querySelector('ul')!;
};

describe('rows leaving together', () => {
  it('puts every ghost in, then measures them all, then starts them all', async () => {
    const list = setup(60);
    for (let i = 0; i < 60; i += 2) list.querySelector(`[data-testid="row-${i}"]`)!.remove();
    await flush();
    expect(log).toEqual([...Array(30).fill('measure with 30 in'), ...Array(30).fill('start')]);
    // each where its row was, in order, closing as one row alone does
    expect([...list.children].map((li) => li.textContent)).toEqual(Array.from({ length: 60 }, (_, i) => `Row ${i}`));
    for (const a of anims) {
      expect(a.opts).toMatchObject({ duration: ROW_EXIT_MS, delay: 0, fill: 'forwards' });
      expect(a.frames[0]).toMatchObject({ height: '40px', opacity: 1 });
    }
  });

  it('takes away all that are done at once, and leaves one still closing', async () => {
    const list = setup(6);
    for (let i = 0; i < 4; i++) list.querySelector(`[data-testid="row-${i}"]`)!.remove();
    await flush();
    for (const a of anims.slice(0, 3)) a.anim.playState = 'finished';
    anims[0]!.anim.onfinish!();
    expect([...list.querySelectorAll('.px-row-ghost')].map((g) => g.textContent)).toEqual(['Row 3']);
    anims[1]!.anim.onfinish!(); // already gone
    anims[3]!.anim.playState = 'finished';
    anims[3]!.anim.onfinish!();
    expect(list.querySelector('.px-row-ghost')).toBeNull();
  });

  it('gives no ghost to a row replaced in place, whichever of many it is', async () => {
    const list = setup(5);
    for (const i of [1, 3]) {
      const row = list.querySelector(`[data-testid="row-${i}"]`)!;
      const fresh = row.cloneNode(true);
      row.replaceWith(fresh);
    }
    list.querySelector('[data-testid="row-4"]')!.remove();
    await flush();
    expect([...list.querySelectorAll('.px-row-ghost')].map((g) => g.textContent)).toEqual(['Row 4']);
  });
});