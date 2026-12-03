// @vitest-environment jsdom
/**
 * When the check-off ding plays: not on the click (which only gets audio ready),
 * but as the row's check fills — timed to peak as it turns fully green. A
 * check-off whose row never leaves a list still dings, a moment later, and never
 * twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/complete-sound', () => ({ playCompleteSound: vi.fn(), playReopenSound: vi.fn(), primeCompleteSound: vi.fn(), REOPEN_PEAK_S: 0.09 }));

import { playCompleteSound, playReopenSound, primeCompleteSound, REOPEN_PEAK_S } from '../src/complete-sound';
import {
  CHECK_FULL_MS,
  DING_FALLBACK_MS,
  markCompleted,
  markReopened,
  REOPEN_ARRIVAL_WAIT_MS,
  REOPEN_ARRIVE_MS,
  REOPEN_LEAVE_MS,
  ROW_ENTER_MS,
  ROW_EXIT_MS,
  watchRowExits,
} from '../src/row-exit';

const play = vi.mocked(playCompleteSound);
const playReopen = vi.mocked(playReopenSound);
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
  playReopen.mockClear();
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

describe('the reopen sound', () => {
  /** A row of task `id` arriving in the (settled) list, laid out `h` px tall. */
  function arrive(list: HTMLElement, id: string, h = 40): void {
    const row = document.createElement('li');
    row.className = 'px-trow';
    row.setAttribute('data-testid', `myday-row-${id}`);
    row.getBoundingClientRect = () => ({ height: h }) as DOMRect;
    list.append(row);
  }

  it('the reopen click only gets audio ready; the sound lands as the task’s row has opened into its list', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markReopened('z');
    expect(prime).toHaveBeenCalledTimes(1);
    expect(playReopen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    arrive(list, 'z');
    await flush();
    expect(playReopen).toHaveBeenCalledTimes(1);
    expect(playReopen).toHaveBeenCalledWith(REOPEN_ARRIVE_MS);
    expect(REOPEN_ARRIVE_MS).toBeLessThan(ROW_ENTER_MS); // the row's opening eases out: nearly there by then
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS * 2);
    expect(playReopen).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled(); // not the ding
  });

  it('a row that cannot open (a folded list) sounds at once; no row at all, after the fallback', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markReopened('folded');
    arrive(list, 'folded', 0);
    await flush();
    expect(playReopen).toHaveBeenCalledWith();
    playReopen.mockClear();
    markReopened('nowhere');
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS);
    expect(playReopen).toHaveBeenCalledTimes(1);
  });

  it('with no row opening anywhere (Tasks › Completed), the sound goes with the done row closing away', async () => {
    const { root, list } = page();
    list.insertAdjacentHTML('beforeend', '<li class="px-trow px-trow--done" data-testid="completed-q"><button class="px-ckb px-ckb--done" data-testid="reopen-q"></button>Quebec</li>');
    stop = watchRowExits(root);
    markReopened('q');
    list.querySelector('[data-testid="completed-q"]')!.remove();
    await flush();
    expect(playReopen).not.toHaveBeenCalled(); // a row opening elsewhere gets first claim…
    await vi.advanceTimersByTimeAsync(REOPEN_ARRIVAL_WAIT_MS);
    expect(playReopen).toHaveBeenCalledTimes(1); // …then the closing row has it, on what is left of its timing
    const at = playReopen.mock.calls[0]![0]!;
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThanOrEqual(REOPEN_LEAVE_MS);
    // while the row is still closing, and reachable after the wait and the sound's own rise
    expect(REOPEN_LEAVE_MS).toBeLessThan(ROW_EXIT_MS);
    expect(REOPEN_LEAVE_MS).toBeGreaterThanOrEqual(REOPEN_ARRIVAL_WAIT_MS + REOPEN_PEAK_S * 1000);
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS);
    expect(playReopen).toHaveBeenCalledTimes(1);
  });

  it('a row opening a beat after the done row left (another list re-rendering) still takes the sound', async () => {
    const { root, list } = page();
    list.insertAdjacentHTML('beforeend', '<li class="px-trow px-trow--done" data-testid="myday-done-r">Romeo</li>');
    stop = watchRowExits(root);
    markReopened('r');
    list.querySelector('[data-testid="myday-done-r"]')!.remove();
    await flush();
    await vi.advanceTimersByTimeAsync(20);
    arrive(list, 'r');
    await flush();
    expect(playReopen).toHaveBeenCalledTimes(1);
    expect(playReopen).toHaveBeenCalledWith(REOPEN_ARRIVE_MS);
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS);
    expect(playReopen).toHaveBeenCalledTimes(1);
  });

  it('another task’s row arriving keeps the mark', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markReopened('mine');
    arrive(list, 'other');
    await flush();
    expect(playReopen).not.toHaveBeenCalled();
    arrive(list, 'mine');
    await flush();
    expect(playReopen).toHaveBeenCalledWith(REOPEN_ARRIVE_MS);
  });
});
