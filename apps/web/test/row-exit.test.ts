// @vitest-environment jsdom
/**
 * row-exit: a row taken out of a list on the page leaves a "ghost" copy in its
 * place that collapses and then goes. jsdom has no Web Animations API, so
 * `Element.prototype.animate` is stubbed here; finishing an animation is
 * calling the stub's `onfinish`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPLETE_TOTAL_MS } from '../src/complete-glass';
import { CARD_ENTER_MS, CARD_EXIT_MS, CARD_RING_MS, COMPLETE_EXIT_MS, COMPLETE_HOLD_MS, markClockedIn, markCompleted, ROW_ENTER_CLASS, ROW_ENTER_END, ROW_ENTER_MS, ROW_ENTER_TINT_MS, ROW_EXIT_MS, watchRowExits } from '../src/row-exit';

interface FakeAnim {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
}

let anims: { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions; anim: FakeAnim }[] = [];
let stop: () => void = () => {};
const realAnimate = Element.prototype.animate;

/** MutationObserver callbacks run as a microtask. */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function page(): { root: HTMLElement; list: HTMLUListElement } {
  document.body.innerHTML = `
    <div id="page">
      <ul class="px-rows" data-testid="list">
        <li class="px-trow" data-testid="row-a"><span id="a-title">Alpha</span><input type="checkbox"></li>
        <li class="px-trow" data-testid="row-b"><span data-testid="title-b">Bravo</span></li>
        <li class="px-trow" data-testid="row-c">Charlie</li>
      </ul>
    </div>`;
  return { root: document.getElementById('page')!, list: document.querySelector('ul')! };
}

beforeEach(() => {
  anims = [];
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    const anim: FakeAnim = { onfinish: null, oncancel: null };
    anims.push({ el: this, frames, opts, anim });
    return anim as unknown as Animation;
  }) as typeof Element.prototype.animate;
});

afterEach(() => {
  stop();
  Element.prototype.animate = realAnimate;
  document.body.innerHTML = '';
});

describe('watchRowExits', () => {
  it('puts a ghost where a removed row was, collapses it, then takes it away', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    const b = list.querySelector('[data-testid="row-b"]')!;
    b.remove();
    await flush();

    const ghost = list.children[1] as HTMLElement;
    expect(ghost.classList.contains('px-row-ghost')).toBe(true);
    expect(ghost.textContent).toBe('Bravo'); // where it was: between Alpha and Charlie
    expect(list.children[2]!.getAttribute('data-testid')).toBe('row-c');
    // findable by nothing, usable by no one
    expect(ghost.hasAttribute('data-testid')).toBe(false);
    expect(ghost.querySelector('[data-testid]')).toBeNull();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    // fades and closes over ROW_EXIT_MS
    expect(anims).toHaveLength(1);
    expect(anims[0]!.el).toBe(ghost);
    expect(anims[0]!.opts.duration).toBe(ROW_EXIT_MS);
    expect(anims[0]!.frames.at(-1)).toMatchObject({ height: '0px', opacity: 0 });

    anims[0]!.anim.onfinish!();
    expect(list.querySelector('.px-row-ghost')).toBeNull();
    expect([...list.children].map((li) => li.getAttribute('data-testid'))).toEqual(['row-a', 'row-c']);
    await flush();
    expect(anims).toHaveLength(1); // the ghost's own removal is not a row leaving
  });

  it('strips ids and keeps what an input showed', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    const a = list.querySelector('[data-testid="row-a"]')!;
    a.querySelector('input')!.checked = true; // live state, not an attribute
    a.remove();
    await flush();
    const ghost = list.querySelector('.px-row-ghost')!;
    expect(ghost.querySelector('[id]')).toBeNull();
    expect(ghost.querySelector('input')!.checked).toBe(true);
    expect(list.firstElementChild).toBe(ghost); // it was first
  });

  it('a row that was MOVED is not a removal', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    list.insertBefore(list.lastElementChild!, list.firstElementChild); // what React does to reorder
    await flush();
    expect(list.querySelector('.px-row-ghost')).toBeNull();
    expect(anims).toHaveLength(0);
  });

  it('a row replaced in place by a new node for the same item is not a removal', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    const old = list.querySelector('[data-testid="row-b"]')!;
    const fresh = old.cloneNode(true);
    list.replaceChild(fresh, old);
    await flush();
    expect(list.querySelector('.px-row-ghost')).toBeNull();
  });

  it('a whole list going away leaves nothing behind', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    list.remove();
    await flush();
    expect(root.querySelector('.px-row-ghost')).toBeNull();
    expect(anims).toHaveLength(0);
  });

  it('placeholder rows ("Nothing available") just go', async () => {
    const { root, list } = page();
    list.insertAdjacentHTML('beforeend', '<li class="px-trow px-muted">Nothing available.</li>');
    stop = watchRowExits(root);
    list.querySelector('.px-muted')!.remove();
    await flush();
    expect(anims).toHaveLength(0);
  });

  it('reduced motion: rows just go', async () => {
    const realMatch = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as unknown as typeof window.matchMedia;
    try {
      const { root, list } = page();
      stop = watchRowExits(root);
      list.querySelector('[data-testid="row-b"]')!.remove();
      await flush();
      expect(list.querySelector('.px-row-ghost')).toBeNull();
    } finally {
      window.matchMedia = realMatch;
    }
  });

  it('a row added to a settled list opens into place, tinted, then measures again', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    const ends: Event[] = [];
    list.addEventListener(ROW_ENTER_END, (e) => ends.push(e));
    const row = document.createElement('li');
    row.className = 'px-trow';
    row.setAttribute('data-testid', 'row-new');
    row.getBoundingClientRect = () => ({ height: 40 }) as DOMRect; // jsdom lays nothing out
    list.prepend(row);
    await flush();

    expect(anims.map((a) => a.el)).toEqual([row, row]);
    expect(anims[0]!.opts.duration).toBe(ROW_ENTER_MS);
    expect(anims[0]!.frames[0]).toMatchObject({ height: '0px', opacity: 0 });
    expect(anims[0]!.frames.at(-1)).toMatchObject({ height: '40px', opacity: 1 });
    expect(anims[1]!.opts.duration).toBe(ROW_ENTER_TINT_MS);
    expect(row.classList.contains(ROW_ENTER_CLASS)).toBe(true);

    anims[0]!.anim.onfinish!();
    expect(row.classList.contains(ROW_ENTER_CLASS)).toBe(false);
    expect(ends).toHaveLength(1);
  });

  it('rows arriving WITH a new list, many at once, or with no height do not animate', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    const li = (id: string, h = 40) => {
      const r = document.createElement('li');
      r.className = 'px-trow';
      r.setAttribute('data-testid', id);
      r.getBoundingClientRect = () => ({ height: h }) as DOMRect;
      return r;
    };
    // a list that just appeared, rows and all — and one added to it right after
    const fresh = document.createElement('ul');
    fresh.append(li('f1'));
    root.append(fresh);
    await flush();
    fresh.append(li('f2'));
    await flush();
    // a list filled in one go
    list.append(li('m1'), li('m2'), li('m3'), li('m4'));
    await flush();
    // folded: nothing laid out
    list.append(li('hidden', 0));
    await flush();
    // a placeholder
    const empty = li('empty');
    empty.classList.add('px-muted');
    list.append(empty);
    await flush();
    expect(anims).toHaveLength(0);
  });

  it('a list swapping its contents (data-row-exit="off") does not animate rows in', async () => {
    const { root, list } = page();
    list.dataset.rowExit = 'off';
    stop = watchRowExits(root);
    const r = document.createElement('li');
    r.className = 'px-trow';
    r.getBoundingClientRect = () => ({ height: 40 }) as DOMRect;
    list.append(r);
    await flush();
    expect(anims).toHaveLength(0);
  });

  it('a task marked completed leaves with a filled check, holds while the glass runs, then closes', async () => {
    const { root, list } = page();
    list.querySelector('[data-testid="row-b"]')!.insertAdjacentHTML('afterbegin', '<button class="px-ckb" data-testid="check-b"></button>');
    stop = watchRowExits(root);
    markCompleted('b');
    list.querySelector('[data-testid="row-b"]')!.remove();
    await flush();

    const ghost = list.querySelector<HTMLElement>('.px-row-ghost')!;
    expect(ghost.classList.contains('px-row-ghost--done')).toBe(true);
    expect(ghost.querySelector('.px-ckb')!.classList.contains('px-ckb--done')).toBe(true);
    // it holds while the glass runs (jsdom has no WebGL, so no glass here), then closes, quicker than a plain exit
    expect(ghost.querySelector('canvas')).toBeNull();
    expect(anims).toHaveLength(1);
    expect(anims[0]!.opts.delay).toBe(COMPLETE_HOLD_MS);
    expect(anims[0]!.opts.duration).toBe(COMPLETE_EXIT_MS);
    expect(COMPLETE_HOLD_MS + COMPLETE_EXIT_MS).toBe(COMPLETE_TOTAL_MS);
    expect(COMPLETE_TOTAL_MS).toBeLessThanOrEqual(400);

    // the mark is used up: the next row to leave just collapses
    list.querySelector('[data-testid="row-c"]')!.remove();
    await flush();
    expect(list.querySelectorAll('.px-row-ghost--done')).toHaveLength(1);
    expect(anims[1]!.opts.delay).toBe(0);
    expect(anims[1]!.opts.duration).toBe(ROW_EXIT_MS);
  });

  it('a row leaving for any other reason just collapses', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    markCompleted('somebody-else');
    list.querySelector('[data-testid="row-a"]')!.remove();
    await flush();
    expect(list.querySelector('.px-row-ghost--done')).toBeNull();
    expect(anims[0]!.opts.delay).toBe(0);
  });

  it('a clocked-in card arrives (opens, then rings) and departs when clocked out', async () => {
    document.body.innerHTML = '<div id="page"><div data-card-list></div></div>';
    const root = document.getElementById('page')!;
    const stack = root.querySelector('[data-card-list]')!;
    stop = watchRowExits(root);
    const card = document.createElement('div');
    card.className = 'px-run-card';
    card.setAttribute('data-testid', 'run-card-1');
    card.innerHTML = '<div class="px-run-banner" data-testid="run-banner">Alpha</div>';
    card.getBoundingClientRect = () => ({ height: 60 }) as DOMRect;
    stack.append(card);
    await flush();

    expect(anims.map((a) => a.el)).toEqual([card, card, card.firstElementChild]); // opens, fades, rings
    expect(anims[0]!.opts.duration).toBe(CARD_ENTER_MS);
    expect(anims[0]!.frames[0]).toMatchObject({ height: '0px' });
    expect(anims[0]!.frames.at(-1)).toMatchObject({ height: '60px' });
    expect(anims[1]!.frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    // the ring waits for the card to stop clipping
    expect(anims[2]!.opts).toMatchObject({ duration: CARD_RING_MS, delay: CARD_ENTER_MS });
    anims[0]!.anim.onfinish!();
    expect(card.classList.contains(ROW_ENTER_CLASS)).toBe(false);

    card.remove();
    await flush();
    const ghost = stack.querySelector<HTMLElement>('.px-row-ghost')!;
    expect(ghost.classList.contains('px-run-card')).toBe(true);
    expect(ghost.querySelector('[data-testid]')).toBeNull();
    expect(anims[3]!.el).toBe(ghost);
    expect(anims[3]!.opts.duration).toBe(CARD_EXIT_MS);
    expect(anims[3]!.frames.at(-1)).toMatchObject({ height: '0px', opacity: 0 });
    anims[3]!.anim.onfinish!();
    expect(stack.children).toHaveLength(0);
  });

  it('every card of a resumed break arrives, however many', async () => {
    document.body.innerHTML = '<div id="page"><div data-card-list></div></div>';
    const root = document.getElementById('page')!;
    stop = watchRowExits(root);
    const cards = [1, 2, 3, 4, 5].map((n) => {
      const c = document.createElement('div');
      c.className = 'px-run-card';
      c.setAttribute('data-testid', `run-card-${n}`);
      c.getBoundingClientRect = () => ({ height: 60 }) as DOMRect;
      return c;
    });
    root.querySelector('[data-card-list]')!.append(...cards);
    await flush();
    expect(new Set(anims.map((a) => a.el))).toEqual(new Set(cards));
  });

  it('markClockedIn lets a newly clocked-in card arrive even before ROW_ENTER_SETTLED_MS', async () => {
    document.body.innerHTML = '<div id="page"></div>';
    const root = document.getElementById('page')!;
    stop = watchRowExits(root);
    const stack = document.createElement('div');
    stack.setAttribute('data-card-list', '');
    root.append(stack);
    await flush(); // stack just appeared: not settled yet

    markClockedIn('task-fast');
    const card = document.createElement('div');
    card.className = 'px-run-card';
    card.setAttribute('data-testid', 'run-card-fast');
    card.innerHTML = '<div class="px-run-banner" data-task="task-fast">Fast</div>';
    card.getBoundingClientRect = () => ({ height: 60 }) as DOMRect;
    stack.append(card);
    await flush();

    expect(anims.map((a) => a.el)).toEqual([card, card, card.firstElementChild]);
    expect(anims[0]!.opts.duration).toBe(CARD_ENTER_MS);
  });

  it('My Day status banners (.px-day-banner) grow in without a ring and depart cleanly', async () => {
    document.body.innerHTML = '<div id="page"><div data-banner-list></div></div>';
    const root = document.getElementById('page')!;
    const host = root.querySelector('[data-banner-list]')!;
    stop = watchRowExits(root);

    const banner = document.createElement('div');
    banner.className = 'px-day-banner';
    banner.innerHTML = '<div class="px-split-note" data-testid="split-note">Split</div>';
    banner.getBoundingClientRect = () => ({ height: 34 }) as DOMRect;
    host.append(banner);
    await flush();

    expect(anims.map((a) => a.el)).toEqual([banner, banner]); // grow + fade, no ring
    expect(anims[0]!.opts.duration).toBe(CARD_ENTER_MS);

    banner.remove();
    await flush();
    const ghost = host.querySelector<HTMLElement>('.px-row-ghost')!;
    expect(ghost.classList.contains('px-day-banner')).toBe(true);
    expect(ghost.querySelector('[data-testid]')).toBeNull();
    expect(anims[2]!.el).toBe(ghost);
    expect(anims[2]!.opts.duration).toBe(CARD_EXIT_MS);
  });

  it('strips FLIP classes from a row ghost if checked off mid-reposition', async () => {
    const { root, list } = page();
    stop = watchRowExits(root);
    const b = list.querySelector('[data-testid="row-b"]')!;
    b.classList.add('px-trow--flipping', 'px-trow--flip-lead');
    b.remove();
    await flush();
    const ghost = list.querySelector('.px-row-ghost')!;
    expect(ghost.classList.contains('px-trow--flipping')).toBe(false);
    expect(ghost.classList.contains('px-trow--flip-lead')).toBe(false);
  });

  it('stops watching when told to', async () => {
    const { root, list } = page();
    watchRowExits(root)();
    list.querySelector('[data-testid="row-b"]')!.remove();
    await flush();
    expect(list.querySelector('.px-row-ghost')).toBeNull();
  });
});
