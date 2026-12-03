// @vitest-environment jsdom
/**
 * When the check-off ding plays: not on the click (which only gets audio ready),
 * but as the row's check fills — timed to peak as it turns fully green. A
 * check-off whose row never leaves a list still dings, a moment later, and never
 * twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/complete-sound', () => ({ playCompleteSound: vi.fn(), primeCompleteSound: vi.fn() }));

import { playCompleteSound, primeCompleteSound } from '../src/complete-sound';
import { CHECK_FULL_MS, DING_FALLBACK_MS, markCompleted, watchRowExits } from '../src/row-exit';

const play = vi.mocked(playCompleteSound);
const prime = vi.mocked(primeCompleteSound);
let stop: () => void = () => {};
const realAnimate = Element.prototype.animate;

function page(): { root: HTMLElement; list: HTMLUListElement } {
  document.body.innerHTML = `
    <div id="page">
      <ul class="px-rows">
        <li class="px-trow" data-testid="row-a"><button class="px-ckb" data-testid="check-a"></button>Alpha</li>
        <li class="px-trow" data-testid="row-b"><button class="px-ckb" data-testid="check-b"></button>Bravo</li>
      </ul>
    </div>`;
  return { root: document.getElementById('page')!, list: document.querySelector('ul')! };
}

beforeEach(() => {
  vi.useFakeTimers();
  play.mockClear();
  prime.mockClear();
  Element.prototype.animate = vi.fn(() => ({ onfinish: null, oncancel: null }) as unknown as Animation);
});

afterEach(() => {
  stop();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  Element.prototype.animate = realAnimate;
  document.body.innerHTML = '';
});

/** Let the MutationObserver's microtask run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('the check-off ding', () => {
  it('the click only gets audio ready; the ding peaks as the leaving row’s check turns fully green', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markCompleted('a');
    expect(prime).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();

    // the check-off is written, and the row leaves a beat later
    await vi.advanceTimersByTimeAsync(120);
    list.querySelector('[data-testid="row-a"]')!.remove();
    await flush();
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith(CHECK_FULL_MS);
    expect(CHECK_FULL_MS).toBeGreaterThanOrEqual(75); // the fill and the tick take 75 ms (theme.css)

    // …and only once: the fallback is cancelled
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS * 2);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('a check-off with no row leaving a list still dings, once, a moment after the click', async () => {
    const { root } = page();
    stop = watchRowExits(root);
    markCompleted('elsewhere');
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS - 1);
    expect(play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith();
  });

  it('a row that leaves after the fallback dinged celebrates without a second ding', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markCompleted('b');
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS);
    expect(play).toHaveBeenCalledTimes(1);
    list.querySelector('[data-testid="row-b"]')!.remove();
    await flush();
    expect(list.querySelector('.px-row-ghost--done')).not.toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
  });
});
