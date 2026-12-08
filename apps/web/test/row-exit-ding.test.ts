// @vitest-environment jsdom
/**
 * When a task's check sounds: not on the click (which only gets audio ready), but
 * with its check's animation — a check-off peaking as the check turns fully green,
 * a reopen as the done row's check has drained back to empty. One whose row never
 * leaves a list still sounds, a moment later, and never twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/complete-sound', () => ({
  playCompleteSound: vi.fn(),
  playReopenSound: vi.fn(),
  primeCompleteSound: vi.fn(),
  whenCompleteSoundReady: (run: () => void) => run(),
}));

import { playCompleteSound, playReopenSound, primeCompleteSound } from '../src/complete-sound';
import { CHECK_EMPTY_MS, CHECK_FULL_MS, DING_FALLBACK_MS, markCompleted, markReopened, REOPEN_HOLD_MS, ROW_EXIT_MS, watchRowExits } from '../src/row-exit';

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


describe('reopening', () => {
  const realAnimate2 = Element.prototype.animate;
  let anims: { el: Element; opts: KeyframeAnimationOptions }[] = [];
  beforeEach(() => {
    anims = [];
    Element.prototype.animate = vi.fn(function (this: Element, _f: Keyframe[], opts: KeyframeAnimationOptions) {
      anims.push({ el: this, opts });
      return { onfinish: null, oncancel: null } as unknown as Animation;
    }) as typeof Element.prototype.animate;
  });
  afterEach(() => {
    Element.prototype.animate = realAnimate2;
  });

  /** A done row of task `id` (green check), as Done today and Tasks › Completed have them. */
  function doneRow(list: HTMLElement, id: string): void {
    list.insertAdjacentHTML('beforeend', `<li class="px-trow px-trow--done" data-testid="completed-${id}"><button class="px-ckb px-ckb--done" data-testid="reopen-${id}"></button>Done ${id}</li>`);
  }

  it('the click only gets audio ready; the done row’s check drains and the reopen sound peaks as it empties, then the row closes', async () => {
    const { root, list } = page();
    doneRow(list, 'q');
    stop = watchRowExits(root);
    markReopened('q');
    expect(prime).toHaveBeenCalledTimes(1);
    expect(playReopen).not.toHaveBeenCalled();
    list.querySelector('[data-testid="completed-q"]')!.remove();
    await flush();

    const ghost = list.querySelector<HTMLElement>('.px-row-ghost')!;
    expect(ghost.classList.contains('px-row-ghost--undone')).toBe(true);
    expect(ghost.classList.contains('px-row-ghost--done')).toBe(false);
    expect(playReopen).toHaveBeenCalledTimes(1);
    expect(playReopen).toHaveBeenCalledWith(CHECK_EMPTY_MS);
    expect(play).not.toHaveBeenCalled(); // not the check-off sound
    // it holds while its check drains (the fill's own 75 ms, reversed), then closes
    expect(CHECK_EMPTY_MS).toBe(CHECK_FULL_MS);
    expect(anims).toHaveLength(1);
    expect(anims[0]!.opts.delay).toBe(REOPEN_HOLD_MS);
    expect(anims[0]!.opts.duration).toBe(ROW_EXIT_MS);

    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS * 2);
    expect(playReopen).toHaveBeenCalledTimes(1); // and only once
  });

  it('only the task’s DONE row drains: its row opening into Available now just opens', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markReopened('a');
    list.querySelector('[data-testid="row-a"]')!.remove(); // a row of the task, but not a done one
    await flush();
    expect(list.querySelector('.px-row-ghost--undone')).toBeNull();
    expect(playReopen).not.toHaveBeenCalled();
  });

  it('no done row leaving at all: the reopen sound still plays, once, after the fallback', async () => {
    const { root } = page();
    stop = watchRowExits(root);
    markReopened('nowhere');
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS - 1);
    expect(playReopen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(playReopen).toHaveBeenCalledTimes(1);
    expect(playReopen).toHaveBeenCalledWith();
  });

  it('a done row leaving after the fallback sounded drains without a second sound', async () => {
    const { root, list } = page();
    doneRow(list, 'late');
    stop = watchRowExits(root);
    markReopened('late');
    await vi.advanceTimersByTimeAsync(DING_FALLBACK_MS);
    list.querySelector('[data-testid="completed-late"]')!.remove();
    await flush();
    expect(list.querySelector('.px-row-ghost--undone')).not.toBeNull();
    expect(playReopen).toHaveBeenCalledTimes(1);
  });
});
