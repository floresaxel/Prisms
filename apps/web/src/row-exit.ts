/**
 * Rows leave a list with an animation instead of vanishing (and enter one with
 * an animation too: see ROW_ENTER_MS below).
 *
 * React removes a row's DOM node the moment its item is gone (checked off,
 * deleted, moved to another project, cleared from Review…), and every list in
 * the app would need its own exit bookkeeping to keep it around. Instead ONE
 * observer watches the page area: when a list row (`li.px-trow`, or the steps
 * panel under one) is taken out of a list that is still on the page, a copy of
 * it — a "ghost" — goes back in its place and collapses: it fades and its
 * height closes to nothing, so the rows below slide up rather than jump. Then
 * the ghost is removed.
 *
 * My Day's running-task cards (`.px-run-card` in a `[data-card-list]`) come and
 * go through the same observer, with a bigger entrance and exit of their own:
 * see `arrive` and `depart`.
 *
 * The ghost is inert and aria-hidden, and carries no `data-testid` or `id`, so
 * nothing can click it, read it out, or find it in place of the real row.
 *
 * Not a removal, so no ghost:
 *  - a row React MOVED (it is back in the document by the time we look);
 *  - a row replaced by a new node for the same item (same `data-testid` is
 *    still in the list);
 *  - a whole list or screen going away (its rows go with it; the list itself
 *    is the removed node, not a row);
 *  - a list marked `data-row-exit="off"` — its content is being swapped for
 *    another list's, and fades out and in as a whole (ScrollRows `rowExit`);
 *  - reduced motion, or a browser without the Web Animations API (tests).
 */

import { COMPLETE_CLOSE_AT_MS, COMPLETE_CLOSE_MS, runGlass } from './complete-glass';
import { playCompleteSound, playReopenSound, primeCompleteSound } from './complete-sound';

/** How long a leaving row takes to fade and close. */
export const ROW_EXIT_MS = 240;

const CARD_CLASS = 'px-run-card';
const BANNER_CLASS = 'px-day-banner';
/** Containers whose children can animate in: lists, the stack of running cards, and My Day status banners. */
const LIST_SELECTOR = 'ul, ol, [data-card-list], [data-banner-list]';
const GHOST_CLASS = 'px-row-ghost';
export const CARD_FADE_AT = 0.45;

const isListEl = (el: Element): boolean =>
  el.tagName === 'UL' || el.tagName === 'OL' || el.hasAttribute('data-card-list') || el.hasAttribute('data-banner-list');

const isExitRow = (el: HTMLElement): boolean =>
  (el.tagName === 'LI' && ((el.classList.contains('px-trow') && !el.classList.contains('px-muted')) || el.classList.contains('px-sub-wrap'))) ||
  el.classList.contains(CARD_CLASS) ||
  el.classList.contains(BANNER_CLASS);

const isEnterRow = (el: HTMLElement): boolean =>
  (el.tagName === 'LI' && el.classList.contains('px-trow') && !el.classList.contains('px-muted') && !el.classList.contains('px-ag-skel')) ||
  el.classList.contains(CARD_CLASS) ||
  el.classList.contains(BANNER_CLASS);

let reducedMotionQuery: MediaQueryList | null | undefined;
let reducedMotionCached = false;
function reducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (reducedMotionQuery === undefined) {
    reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionCached = reducedMotionQuery.matches;
    reducedMotionQuery.addEventListener?.('change', (e) => {
      reducedMotionCached = e.matches;
    });
  }
  return reducedMotionCached;
}

/** A copy of `row` that looks like it and does nothing. */
function ghostOf(row: HTMLElement): HTMLElement {
  const ghost = row.cloneNode(true) as HTMLElement;
  for (const el of [ghost, ...ghost.querySelectorAll<HTMLElement>('[data-testid], [id]')]) {
    el.removeAttribute('data-testid');
    el.removeAttribute('id');
  }
  // cloneNode copies attributes, not live state: carry over what an input shows
  const from = row.querySelectorAll('input, textarea, select');
  const to = ghost.querySelectorAll('input, textarea, select');
  from.forEach((src, i) => {
    const dst = to[i];
    if (src instanceof HTMLInputElement && dst instanceof HTMLInputElement) {
      dst.checked = src.checked;
      dst.value = src.value;
    } else if ((src instanceof HTMLTextAreaElement || src instanceof HTMLSelectElement) && dst) {
      (dst as HTMLTextAreaElement | HTMLSelectElement).value = src.value;
    }
  });
  ghost.classList.remove(ROW_ENTER_CLASS, 'px-trow--flipping', 'px-trow--flip-lead');
  ghost.classList.add(GHOST_CLASS);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  return ghost;
}

/** Put `ghost` where the row was: before its old next sibling, else after its old previous one. */
function insertAt(list: Node, ghost: HTMLElement, prev: Node | null, next: Node | null): void {
  if (next && next.parentNode === list) list.insertBefore(ghost, next);
  else if (prev && prev.parentNode === list) list.insertBefore(ghost, prev.nextSibling);
  else list.appendChild(ghost);
}

/**
 * A task CHECKED OFF leaves with a moment of its own: its ghost's check fills
 * green and the tick draws itself, and while it does a pane of clear glass
 * settles over the row; the task warps up through it and fades as its rim
 * refracts and catches the light — then the row closes (complete-glass.ts; CSS
 * `.px-row-ghost--done`). The check-off sound peaks as the check turns fully green
 * (complete-sound.ts).
 *
 * The list can't tell a completion from any other removal, so whoever checks a
 * task off says so first with `markCompleted(id)`; the next row of that task to
 * leave a list (one whose `data-testid`, or a control inside it, ends in
 * `-<id>`) is the one that celebrates. A mark nobody uses is forgotten after
 * `COMPLETE_MARK_TTL_MS`.
 */
/** How long a completed row stays at full height before it starts to close, and how long it takes to. */
export const COMPLETE_HOLD_MS = COMPLETE_CLOSE_AT_MS;
export const COMPLETE_EXIT_MS = COMPLETE_CLOSE_MS;
const COMPLETE_MARK_TTL_MS = 4000;
const DONE_CLASS = 'px-row-ghost--done';
/**
 * From a ghost dressed as done to its check fully green: the fill and the tick both
 * end 75 ms in (theme.css `.px-row-ghost--done .px-ckb`), plus the frame it takes
 * the class to be painted. The check-off sound peaks then.
 */
export const CHECK_FULL_MS = 75 + 16;
/** A check-off (or reopen) whose row never leaves a list (none on screen) still sounds, this long after the click. */
export const DING_FALLBACK_MS = 400;

/**
 * Tasks a click has just checked off (or reopened), waiting for one of their rows
 * to leave (or enter) a list. Each mark carries its sound: it plays with the row's
 * animation — or after `DING_FALLBACK_MS` if no row of the task moves (none on
 * screen), and never twice.
 */
function soundMarks(play: () => void) {
  const marks = new Map<string, { until: number; fallback: ReturnType<typeof setTimeout> | null }>();
  return {
    mark(taskId: string): void {
      primeCompleteSound(); // the click is the gesture browsers need to start audio
      const prev = marks.get(taskId);
      if (prev?.fallback) clearTimeout(prev.fallback);
      const entry = { until: Date.now() + COMPLETE_MARK_TTL_MS, fallback: null as ReturnType<typeof setTimeout> | null };
      entry.fallback = setTimeout(() => {
        entry.fallback = null;
        play();
      }, DING_FALLBACK_MS);
      marks.set(taskId, entry);
    },
    /** The row is one of a marked task's? Then the mark is used up, and says whether its sound is still to play. */
    take(row: HTMLElement): { sound: boolean } | null {
      const id = find(row);
      if (id === null) return null;
      const entry = marks.get(id)!;
      marks.delete(id);
      const sound = entry.fallback !== null; // not already played by the fallback
      if (entry.fallback) clearTimeout(entry.fallback);
      return { sound };
    },
  };
  function find(row: HTMLElement): string | null {
    if (!row.matches('li.px-trow') || marks.size === 0) return null;
    const now = Date.now();
    for (const [id, entry] of marks) {
      if (entry.until < now) {
        marks.delete(id);
        continue;
      }
      const sel = `[data-testid$="-${id}"]`;
      if (row.matches(sel) || row.querySelector(sel)) return id;
    }
    return null;
  }
}

const completing = soundMarks(() => playCompleteSound());
const clockingIn = new Map<string, number>();

/**
 * Call right before clocking into a task so its running-timer card still
 * animates into My Day's card stack even when clocked in right after navigating.
 */
export function markClockedIn(taskId: string): void {
  clockingIn.set(taskId, Date.now() + COMPLETE_MARK_TTL_MS);
}

function takeClockIn(card: HTMLElement): boolean {
  if (clockingIn.size === 0) return false;
  const now = Date.now();
  for (const [id, until] of clockingIn) {
    if (until < now) {
      clockingIn.delete(id);
      continue;
    }
    if (card.querySelector(`[data-task="${id}"], [data-testid="run-clock-out-${id}"]`)) {
      clockingIn.delete(id);
      return true;
    }
  }
  return false;
}

/**
 * Call from the click that checks a task off: its row leaves with the completion
 * flourish, and the check-off sound peaks as that row's check turns fully green. The click
 * gets audio ready (it is the gesture browsers need); the sound itself waits for the
 * row — and plays anyway after DING_FALLBACK_MS if no row of the task leaves a list.
 */
export function markCompleted(taskId: string): void {
  completing.mark(taskId);
}

/** The row is a check-off's to celebrate? Then the mark is used up, and says whether its sound is still to play. */
function takeCompletion(row: HTMLElement): { ding: boolean } | null {
  const t = completing.take(row);
  return t && { ding: t.sound };
}

/**
 * A REOPENED task's done row (Done today, Tasks › Completed) leaves through the
 * reverse of a check-off: its green check drains back to an empty circle and the
 * tick erases (CSS `.px-row-ghost--undone`), and the reopen sound — the ding —
 * peaks as it is empty, at CHECK_EMPTY_MS. Only then does the row close.
 */
export const CHECK_EMPTY_MS = CHECK_FULL_MS;
/** How long a reopened row holds while its check drains, before it starts to close. */
export const REOPEN_HOLD_MS = CHECK_EMPTY_MS;
const UNDONE_CLASS = 'px-row-ghost--undone';
const reopening = soundMarks(() => playReopenSound());

/** Call from the click that reopens a done task: its done row's check drains, with the reopen sound peaking as it empties. */
export function markReopened(taskId: string): void {
  reopening.mark(taskId);
}

/** Dress a ghost as a completed task: a filled, drawn check, with the check-off sound peaking as it fills. (The glass runs once it is in place.) */
function celebrate(ghost: HTMLElement, ding: boolean): void {
  ghost.classList.add(DONE_CLASS);
  ghost.querySelector('.px-ckb')?.classList.add('px-ckb--done');
  if (ding) playCompleteSound(CHECK_FULL_MS);
}

/** Dress a reopened task's done-row ghost: its check drains, with the reopen sound peaking as it empties. */
function uncelebrate(ghost: HTMLElement, sound: boolean): void {
  ghost.classList.add(UNDONE_CLASS);
  if (sound) playReopenSound(CHECK_EMPTY_MS);
}

/** A ghost's box as it stands. Read off (a computed style is live), so that many ghosts are measured before the first one moves. */
interface GhostBox {
  height: string;
  paddingTop: string;
  paddingBottom: string;
  marginTop: string;
  marginBottom: string;
  borderBottomWidth: string;
}
function ghostBox(ghost: HTMLElement): GhostBox {
  const h = ghost.getBoundingClientRect().height;
  const { paddingTop, paddingBottom, marginTop, marginBottom, borderBottomWidth } = getComputedStyle(ghost);
  return { height: `${h}px`, paddingTop, paddingBottom, marginTop, marginBottom, borderBottomWidth };
}

/** Ghosts that left together, still closing. */
type Leaving = Map<HTMLElement, Animation>;

/**
 * Take `ghost` away once `anim` has run, along with every ghost that left with it and
 * is done too: the browser reports their ends one by one, and each removal on its own
 * has everything that watches the list measure it again.
 */
function goWhenDone(ghost: HTMLElement, anim: Animation, together: Leaving): void {
  together.set(ghost, anim);
  const done = () => {
    for (const [g, a] of together) {
      if (g !== ghost && a.playState !== 'finished') continue;
      together.delete(g);
      g.remove();
    }
  };
  anim.onfinish = done;
  anim.oncancel = done;
}

function collapse(ghost: HTMLElement, box: GhostBox, together: Leaving, delay = 0, duration = ROW_EXIT_MS): void {
  const anim = ghost.animate(
    [
      { height: box.height, opacity: 1, paddingTop: box.paddingTop, paddingBottom: box.paddingBottom, marginTop: box.marginTop, marginBottom: box.marginBottom, borderBottomWidth: box.borderBottomWidth },
      { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', borderBottomWidth: '0px' },
    ],
    { duration, delay, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
  );
  goWhenDone(ghost, anim, together);
}

/**
 * A task CLOCKED IN arrives as a card: it opens its own space (the page below
 * slides down), drops the last few pixels into place as it fades in, and one blue
 * ring leaves its edge — "this one is live now".
 */
export const CARD_ENTER_MS = 380;
export const CARD_RING_MS = 900;
/** Clocked out, it lets go: fades and draws back first, then the space closes. */
export const CARD_EXIT_MS = 360;

function boxOf(cs: CSSStyleDeclaration, h: number): Keyframe {
  return { height: `${h}px`, marginTop: cs.marginTop, marginBottom: cs.marginBottom };
}
const NO_BOX: Keyframe = { height: '0px', marginTop: '0px', marginBottom: '0px' };

function arrive(card: HTMLElement, withRing = true): void {
  const h = card.getBoundingClientRect().height;
  if (!(h > 0)) return;
  const cs = getComputedStyle(card);
  card.classList.add(ROW_ENTER_CLASS);
  const grow = card.animate(
    [
      { ...NO_BOX, transform: 'translateY(-10px) scale(0.97)' },
      { ...boxOf(cs, h), transform: 'none' },
    ],
    { duration: CARD_ENTER_MS, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
  );
  // its own, even timing: on the opening's curve the fade would be over in a blink
  card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CARD_ENTER_MS, easing: 'linear' });
  const done = () => card.classList.remove(ROW_ENTER_CLASS);
  grow.onfinish = done;
  grow.oncancel = done;
  if (!withRing) return;
  const banner = card.firstElementChild;
  if (!(banner instanceof HTMLElement)) return;
  const own = getComputedStyle(banner);
  const ring = own.getPropertyValue('--px-blue').trim() || '#2459e6';
  const rest = own.boxShadow && own.boxShadow !== 'none' ? `${own.boxShadow}, ` : '';
  banner.animate(
    [
      { boxShadow: `${rest}0 0 0 0 color-mix(in srgb, ${ring} 45%, transparent)` },
      { boxShadow: `${rest}0 0 0 9px color-mix(in srgb, ${ring} 0%, transparent)` },
    ],
    // after the card has opened: while it opens it clips, and would cut the ring off
    { duration: CARD_RING_MS, delay: CARD_ENTER_MS, easing: 'ease-out' },
  );
}

function depart(ghost: HTMLElement, { height, marginTop, marginBottom }: GhostBox, together: Leaving): void {
  const full: Keyframe = { height, marginTop, marginBottom };
  const gone: Keyframe = { opacity: 0, transform: 'scale(0.95)' };
  const anim = ghost.animate(
    [
      { ...full, opacity: 1, transform: 'none' },
      { ...full, ...gone, offset: CARD_FADE_AT },
      { ...NO_BOX, ...gone },
    ],
    { duration: CARD_EXIT_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
  );
  goWhenDone(ghost, anim, together);
}

/**
 * Rows ENTER a list with an animation too: a task added to a list that was
 * already on the page (captured, assigned there from another list, put back by
 * an undo) opens into its place — its height grows from nothing so the rows
 * below slide down, it fades in, and it holds a faint blue tint for a moment so
 * the eye finds where it went.
 *
 * Not an arrival, so no animation:
 *  - a list that has just appeared (a screen opening, a panel unfolding, the
 *    first load): its rows arrive with it — only a list on the page for at
 *    least `ROW_ENTER_SETTLED_MS` animates rows into it;
 *  - more than `ROW_ENTER_MAX` rows landing in one list at once (a list being
 *    filled or refiltered, not a task being added);
 *  - a row React moved, or replaced by a new node for the same item (its
 *    `data-testid` left the same list in the same batch);
 *  - placeholders and skeletons, the ghosts above, a list marked
 *    `data-row-exit="off"`, a row with no height (a folded list), reduced motion.
 *
 * While a row opens it carries `ROW_ENTER_CLASS`, and when it is done it sends
 * `ROW_ENTER_END` up from itself — ScrollRows sizes its card by a row's height,
 * so it measures past opening rows and again once they have opened.
 */
export const ROW_ENTER_MS = 260;
export const ROW_ENTER_TINT_MS = 1400;
export const ROW_ENTER_SETTLED_MS = 800;
export const ROW_ENTER_MAX = 3;
export const ROW_ENTER_CLASS = 'px-row-in';
export const ROW_ENTER_END = 'px-row-in-end';

/** Open `row` into its list; false when it can't (not laid out: a folded list). */
function open(row: HTMLElement): boolean {
  const h = row.getBoundingClientRect().height;
  if (!(h > 0)) return false; // not laid out (a folded list)
  const cs = getComputedStyle(row);
  row.classList.add(ROW_ENTER_CLASS);
  const grow = row.animate(
    [
      { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', borderBottomWidth: '0px' },
      { height: `${h}px`, opacity: 1, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginTop: cs.marginTop, marginBottom: cs.marginBottom, borderBottomWidth: cs.borderBottomWidth },
    ],
    { duration: ROW_ENTER_MS, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
  );
  const done = () => {
    row.classList.remove(ROW_ENTER_CLASS);
    row.dispatchEvent(new Event(ROW_ENTER_END, { bubbles: true }));
  };
  grow.onfinish = done;
  grow.oncancel = done;
  const tint = cs.getPropertyValue('--px-blue-bg').trim() || '#eef3ff';
  row.animate([{ backgroundColor: tint }, { backgroundColor: tint, offset: 0.35 }, { backgroundColor: cs.backgroundColor }], {
    duration: ROW_ENTER_TINT_MS,
    easing: 'ease-out',
  });
  return true;
}

/** Watch `root` for list rows being removed or added and animate them out or in. Returns the stop function. */
export function watchRowExits(root: HTMLElement | null): () => void {
  if (!root || typeof MutationObserver === 'undefined' || typeof Element.prototype.animate !== 'function') return () => {};
  // when each list was first on the page: rows only animate into a settled one
  const seen = new WeakMap<Element, number>();
  const note = (el: Element, at: number) => {
    if (isListEl(el) && !seen.has(el)) seen.set(el, at);
    if (!el.firstElementChild) return;
    const nested = el.querySelectorAll(LIST_SELECTOR);
    for (let i = 0; i < nested.length; i++) {
      const l = nested[i]!;
      if (!seen.has(l)) seen.set(l, at);
    }
  };
  note(root, -Infinity); // what is on the page already counts as settled
  const enter = (records: MutationRecord[], now: number, removedSet: Set<Node>) => {
    // what left each list in this batch, by test id: coming back is a move or a re-render
    const left = new Map<Node, Set<string>>();
    const added = new Map<HTMLElement, HTMLElement[]>();
    for (const rec of records) {
      for (let i = 0; i < rec.removedNodes.length; i++) {
        const n = rec.removedNodes[i]!;
        const id = n instanceof HTMLElement ? n.getAttribute('data-testid') : null;
        if (!id) continue;
        let ids = left.get(rec.target);
        if (!ids) left.set(rec.target, (ids = new Set()));
        ids.add(id);
      }
      const list = rec.target;
      if (!(list instanceof HTMLElement) || !isListEl(list)) continue;
      for (let i = 0; i < rec.addedNodes.length; i++) {
        const n = rec.addedNodes[i]!;
        if (!(n instanceof HTMLElement) || !n.isConnected || n.parentNode !== list) continue;
        if (!isEnterRow(n) || n.classList.contains(GHOST_CLASS)) continue;
        const rows = added.get(list) ?? [];
        if (!rows.includes(n)) rows.push(n);
        added.set(list, rows);
      }
    }
    for (const [list, rows] of added) {
      const isCardStack = list.hasAttribute('data-card-list');
      const isBannerList = list.hasAttribute('data-banner-list');
      // (a break resumed brings every card back at once, and each of them should arrive)
      if (list.dataset.rowExit === 'off' || (rows.length > ROW_ENTER_MAX && !isCardStack)) continue;
      const settled = now - (seen.get(list) ?? now) >= (isBannerList ? 100 : ROW_ENTER_SETTLED_MS);
      const gone = left.get(list);
      for (const row of rows) {
        const id = row.getAttribute('data-testid');
        if (row.querySelector('[aria-busy="true"]') || (id && gone?.has(id))) continue;
        if (removedSet.has(row)) continue; // moved
        if (row.classList.contains(CARD_CLASS)) {
          if (!settled && !takeClockIn(row)) continue;
          arrive(row, true);
          continue;
        }
        if (row.classList.contains(BANNER_CLASS)) {
          if (!settled) continue;
          arrive(row, false);
          continue;
        }
        if (!settled) continue;
        open(row);
      }
    }
  };
  const observer = new MutationObserver((records) => {
    const now = performance.now();
    // Skip mutations inside rich-text editors: the journal editor mutates its DOM
    // on every keystroke. Matched by its editable root, not the editor's class
    // name: this module is in the startup chunk, and load-budget.spec.ts fails
    // the build when the editor library's name appears there.
    const relevant: MutationRecord[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]!;
      const t = rec.target;
      if (t instanceof Element && t.closest('[contenteditable="true"]')) continue;
      relevant.push(rec);
      for (let j = 0; j < rec.addedNodes.length; j++) {
        const n = rec.addedNodes[j]!;
        if (n instanceof Element) note(n, now);
      }
    }
    if (relevant.length === 0 || reducedMotion()) return;
    const removedSet = new Set<Node>();
    for (let i = 0; i < relevant.length; i++) {
      const rn = relevant[i]!.removedNodes;
      for (let j = 0; j < rn.length; j++) removedSet.add(rn[j]!);
    }
    enter(relevant, now, removedSet);
    // Every ghost goes in first, then all are measured, then all start: put in, measured
    // and started one by one, a refilter that drops a hundred rows laid the list out a hundred times.
    const leaving: { ghost: HTMLElement; how: 'done' | 'reopened' | 'card' | 'row' }[] = [];
    // what each list still holds, by test id (ghosts have none)
    const still = new Map<HTMLElement, Set<string>>();
    const holds = (list: HTMLElement, testId: string): boolean => {
      let ids = still.get(list);
      if (!ids) {
        still.set(list, (ids = new Set()));
        for (let k = 0; k < list.children.length; k++) {
          const id = list.children[k]!.getAttribute('data-testid');
          if (id) ids.add(id);
        }
      }
      return ids.has(testId);
    };
    for (let i = 0; i < relevant.length; i++) {
      const rec = relevant[i]!;
      const list = rec.target;
      if (!(list instanceof HTMLElement) || !list.isConnected || !isListEl(list)) continue; // the whole list went away or not a list
      if (list.dataset.rowExit === 'off') continue; // the list is being swapped for another one, which fades as a whole
      for (let j = 0; j < rec.removedNodes.length; j++) {
        const node = rec.removedNodes[j]!;
        if (!(node instanceof HTMLElement) || node.isConnected) continue; // moved, not removed
        if (!isExitRow(node) || node.classList.contains(GHOST_CLASS)) continue;
        const testId = node.getAttribute('data-testid');
        if (testId && holds(list, testId)) continue; // re-rendered in place
        const completion = takeCompletion(node);
        const done = completion !== null;
        // a reopened task's DONE row (the one with the green check) is the one that drains
        const reopened = !done && node.querySelector('.px-ckb--done') ? reopening.take(node) : null;
        const ghost = ghostOf(node);
        if (completion) celebrate(ghost, completion.ding);
        if (reopened) uncelebrate(ghost, reopened.sound);
        insertAt(list, ghost, rec.previousSibling, rec.nextSibling);
        const card = ghost.classList.contains(CARD_CLASS) || ghost.classList.contains(BANNER_CLASS);
        leaving.push({ ghost, how: done ? 'done' : card ? 'card' : reopened ? 'reopened' : 'row' });
      }
    }
    const boxes = leaving.map(({ ghost }) => ghostBox(ghost));
    const together: Leaving = new Map();
    leaving.forEach(({ ghost, how }, i) => {
      const box = boxes[i]!;
      if (how === 'done') {
        runGlass(ghost);
        collapse(ghost, box, together, COMPLETE_HOLD_MS, COMPLETE_EXIT_MS);
      } else if (how === 'card') depart(ghost, box, together);
      else if (how === 'reopened') collapse(ghost, box, together, REOPEN_HOLD_MS);
      else collapse(ghost, box, together);
    });
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
