import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

import { attachGlassEdges } from '../glass-edges';
import { CARD_EXIT_MS, CARD_FADE_AT, ROW_ENTER_CLASS, ROW_ENTER_END } from '../row-exit';
import { FlipRows } from '../row-flip';
import { measured, measuredNextFrame, watchSize, type Measured } from '../shared-observers';
import { useScrollFade } from './useScrollFade';

/**
 * A card of rows (`.px-rows`) that shows at most `maxRows` (or `maxHeightPx`
 * when fitted to the viewport) and scrolls the rest.
 *
 * No scroll bar: the edge with more behind it fades out inside the card
 * (`useScrollFade`) and goes out of focus as it does (a blur strip over that
 * edge) — or, where WebGL is there, is drawn as glass (glass-edges.ts). The card keeps its border and shadow — only the rows inside are masked
 * — so it reads as a bubble with a list that fades, not a list that fades away.
 *
 * The limit is a HEIGHT, not a count: room for `maxRows` rows of two lines each
 * (a row's own padding and border, plus two lines of its title). It does not
 * follow the rows actually there, so the card keeps one size as they change:
 * one-line rows fit more than `maxRows` in it, rows that wrap onto three lines
 * fewer, and a steps panel opened under a task scrolls with the rest. A list
 * shorter than that is just as tall as its rows, with nothing to scroll and no
 * fade. The limit is written straight onto the list's style during layout, so
 * the card's height is final before anything paints.
 *
 * `swapKey` names what the card is showing. When it changes — another list put
 * in its place — the card grows or shrinks from its old height to its new one
 * rather than jumping (its overflow is already hidden, so the rows are clipped
 * while it moves). Passing `resizeAnim` lets dynamic viewport-fit changes
 * animate the same way.
 *
 * `flipOrder`, when provided, FLIP-animates existing rows whenever their
 * rendered order changes (pinning / unpinning).
 *
 * `testId` goes on the `<ul>`, where the rows are — the same element the tests
 * and the `li` locators have always used.
 */
const isRow = (el: Element) => el.classList.contains('px-trow') && !el.classList.contains('px-row-ghost');
/** A row whose height is its own: not one still opening into the list (row-exit.ts). */
const isSettledRow = (el: Element) => isRow(el) && !el.classList.contains(ROW_ENTER_CLASS);

/**
 * One line of `el`'s text, in px: its line height — or, where that is `normal`
 * (a font's own spacing, which no style states), the height of a one-line probe
 * set in the same font. NaN when nothing can be measured (jsdom).
 */
function lineHeightOf(el: HTMLElement, probeHost: HTMLElement, scale = 1): number {
  const cs = getComputedStyle(el);
  const stated = parseFloat(cs.lineHeight);
  if (stated > 0) return stated;
  const known = normalLine.get(cs.font);
  if (known !== undefined) return known;
  const probe = document.createElement('span');
  probe.textContent = 'Ag';
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};line-height:normal`;
  probeHost.appendChild(probe);
  const h = probe.getBoundingClientRect().height / scale;
  probe.remove();
  if (!(h > 0)) return NaN; // not laid out (a folded list): measured again once it shows
  normalLine.set(cs.font, h);
  return h;
}

/** `normal` line heights already measured, by font — forgotten when a web font arrives and changes them. */
const normalLine = new Map<string, number>();
if (typeof document !== 'undefined') document.fonts?.addEventListener?.('loadingdone', () => normalLine.clear());

/**
 * How much `el` is drawn scaled by a transform on it or an ancestor: its drawn
 * width over its laid-out width (the larger side, so offsetWidth's whole-pixel
 * rounding barely shows). 1 when they agree to within a pixel, or can't be told.
 */
function layoutScale(el: HTMLElement): number {
  const drawn = el.getBoundingClientRect().width;
  const laid = el.offsetWidth;
  return drawn > 0 && laid > 0 && Math.abs(drawn - laid) >= 1 ? drawn / laid : 1;
}

/**
 * A two-line row's height for this list (NaN if it can't be told), from the
 * shape of its first row rather than from what its rows happen to hold: that
 * row as it is, but with its title on ONE line (any wrapped lines taken off) —
 * and, when it has no second line of its own (a meta line, `.px-t-meta` /
 * `.px-ag-row-sub`), one more title line added. So a list whose rows are a
 * title over a meta line budgets exactly such rows, padding, chips and gaps and
 * all, and a list of bare titles budgets them a second line each. Rows drawn
 * as separate cards (the Agenda's To schedule list) count the gap under them.
 */
export function twoLineRow(row: HTMLElement, probeHost: HTMLElement): number {
  // in layout px: the card may be mid-scale (the Agenda's side cards grow in from
  // 0.94 when the span changes), and a limit measured through that would stay short
  const scale = layoutScale(probeHost);
  const rowH = row.getBoundingClientRect().height / scale;
  if (!(rowH > 0)) return NaN; // not laid out (a folded list): measured again once it shows
  const title = row.querySelector<HTMLElement>('.px-t-title, .px-ag-row-title');
  const line = lineHeightOf(title ?? row, probeHost, scale);
  if (!(line > 0)) return NaN;
  const titleLines = title ? Math.max(1, Math.round(title.getBoundingClientRect().height / scale / line)) : 1;
  const hasSecond = row.querySelector('.px-t-meta, .px-ag-row-sub') !== null;
  // rows drawn as separate cards keep a gap under each: it is part of a row's room
  const gap = parseFloat(getComputedStyle(row).marginBottom) || 0;
  return rowH - (titleLines - 1) * line + (hasSecond ? 0 : line) + gap;
}

/** How long the card takes to grow or shrink to a swapped-in list. */
export const SWAP_GROW_MS = 280;
const SWAP_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

export type ScrollResizeAnim =
  | { kind: 'none' }
  | { kind: 'smooth'; duration?: number; easing?: string }
  | { kind: 'timer-enter'; duration?: number; easing?: string }
  | { kind: 'timer-exit'; duration?: number; easing?: string };

let reducedMotionQuery: MediaQueryList | null | undefined;
let reducedMotionCached = false;
function initReducedMotion(): boolean {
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

function canAnimate(el: HTMLElement): boolean {
  if (typeof el.animate !== 'function') return false;
  return !initReducedMotion();
}

export function ScrollRows({
  testId,
  id,
  maxRows = 10,
  maxHeightPx,
  fillHeight = false,
  fill = false,
  resizeAnim,
  swapKey,
  flipOrder,
  className,
  listClassName,
  rowExit = true,
  cardRef: extCardRef,
  listRef: extListRef,
  children,
}: {
  testId: string;
  /** The list's DOM id (what a fold button's `aria-controls` points at). */
  id?: string;
  maxRows?: number;
  /** Explicit height cap in px (e.g. viewport-fitted); when > 0, overrides `maxRows`. */
  maxHeightPx?: number | null;
  /** When true alongside `maxHeightPx`, also sets `height` so the card bottom sits at the fitted edge. */
  fillHeight?: boolean;
  /**
   * No limit of its own: the panel around it sizes the list (CSS makes it take
   * the rest of the panel), and it scrolls whatever doesn't fit, the glass edge
   * over the cut. The Agenda's To schedule list, which runs to the panel's foot.
   */
  fill?: boolean;
  /** Controls how `maxHeightPx` changes animate; omit to animate only on `swapKey`. */
  resizeAnim?: ScrollResizeAnim | null;
  swapKey?: string;
  /** Rendered row IDs in order; when supplied, order changes (e.g. pin/unpin) FLIP-animate. */
  flipOrder?: readonly string[];
  /** Added to the card (`px-rows--flush` — no border of its own, inside a panel; `px-rows--muted`; `px-hide` while folded). */
  className?: string;
  /** Added to the list (`<ul>`). */
  listClassName?: string;
  /** false while the whole list is being replaced: its old rows go without an exit each. */
  rowExit?: boolean;
  cardRef?: RefObject<HTMLDivElement | null>;
  listRef?: RefObject<HTMLUListElement | null>;
  children: ReactNode;
}) {
  // the fade lengths live on the card: its list masks itself by them and its two
  // blur strips (CSS ::before / ::after) are as tall as them
  const card = useRef<HTMLDivElement>(null);
  const ref = useScrollFade<HTMLUListElement>(72, card, { handoff: true });
  // the card's height as last laid out, the key it was showing, and its grow/shrink
  const lastH = useRef<number | null>(null);
  const lastKey = useRef(swapKey);
  const lastMaxH = useRef<string | null>(null);
  const targetWant = useRef('');
  const grow = useRef<Animation | null>(null);
  const lastMeasureSig = useRef<string>('');
  const lastFirstRow = useRef<HTMLElement | undefined>(undefined);

  const growing = () => {
    const a = grow.current;
    return a !== null && a.playState !== 'finished' && a.playState !== 'idle';
  };

  /**
   * The list's height limit, or null to keep the one it has. Unless `force`d, the
   * rows aren't measured again while nothing that sizes them changed (same row
   * budget, width and first row): measuring forces a layout on every render.
   */
  const computeWant = (force = false): string | null => {
    const ul = ref.current;
    if (!ul) return null;
    if (fill) {
      lastMeasureSig.current = '';
      return '';
    }
    if (maxHeightPx != null && maxHeightPx > 0) {
      lastMeasureSig.current = ''; // measure again once the explicit cap goes
      return `${Math.round(maxHeightPx)}px`;
    }
    const children = ul.children;
    let first: HTMLElement | undefined;
    let anyRow = false;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (isSettledRow(child)) {
        first = child as HTMLElement;
        anyRow = true;
        break;
      }
      if (!anyRow && isRow(child)) anyRow = true;
    }
    // the only rows are still opening: their height says nothing yet, keep the limit (measured again when they're open)
    if (!first && anyRow) return null;
    const sig = `${maxRows}|${ul.clientWidth}|${first ? 1 : 0}`;
    if (!force && sig === lastMeasureSig.current && first === lastFirstRow.current) return null;
    // room for maxRows two-line rows, whatever the rows there now happen to be
    // (plus the list's own padding, where it has some: the room around a list of cards)
    const cs = getComputedStyle(ul);
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const h = first && card.current ? Math.round(maxRows * twoLineRow(first, card.current) + pad) : NaN;
    // only cache the signature when we got a valid measurement (or there are no rows);
    // folded lists (`px-hide`) yield NaN and must be re-measured once visible
    if (!first || h > 0) {
      lastMeasureSig.current = sig;
      lastFirstRow.current = first;
    }
    // no rows, or nothing to measure them by (jsdom): no limit
    return h > 0 ? `${h}px` : '';
  };

  const applySizing = (ul: HTMLUListElement, want: string) => {
    if (ul.style.maxHeight !== want) ul.style.maxHeight = want;
    const wantH = fillHeight && maxHeightPx != null && maxHeightPx > 0 ? want : '';
    if (ul.style.height !== wantH) ul.style.height = wantH;
  };

  const startGrow = (from: number | null, to: number, spec: Exclude<ScrollResizeAnim, { kind: 'none' }>, want: string) => {
    const c = card.current;
    const ul = ref.current;
    if (!c || !ul || from === null || Math.abs(from - to) < 1 || !canAnimate(c)) return;
    targetWant.current = want;
    // While the card resizes, let the list fill the card's animated height so
    // shrinking never exposes a blank white band above the bottom border.
    if (want !== '') ul.style.maxHeight = '100%';
    c.dataset.swapping = '1';
    const anim =
      spec.kind === 'timer-exit'
        ? c.animate([{ height: `${from}px` }, { height: `${from}px`, offset: CARD_FADE_AT }, { height: `${to}px` }], {
            duration: spec.duration ?? CARD_EXIT_MS,
            easing: spec.easing ?? 'cubic-bezier(0.4, 0, 0.2, 1)',
          })
        : c.animate([{ height: `${from}px` }, { height: `${to}px` }], {
            duration: spec.duration ?? SWAP_GROW_MS,
            easing: spec.easing ?? SWAP_EASE,
          });
    grow.current = anim;
    const finish = () => {
      if (grow.current !== anim) return;
      grow.current = null;
      delete c.dataset.swapping;
      if (ref.current) applySizing(ref.current, targetWant.current);
      c.dispatchEvent(new Event('px-swap-end'));
    };
    anim.onfinish = finish;
    anim.oncancel = finish;
  };

  const tracksHeight = swapKey !== undefined || resizeAnim !== undefined;

  /** Measure the rows afresh; hands back what sets the limit (every list's on the page: measured, then set). */
  const applySettled: Measured = () => {
    const ul = ref.current;
    const c = card.current;
    if (!ul || !c) return null;
    const want = computeWant(true);
    return () => {
      if (growing()) {
        if (want !== null) targetWant.current = want;
        return;
      }
      if (want !== null) {
        applySizing(ul, want);
        lastMaxH.current = want;
      }
      if (!tracksHeight) return;
      measured(() => {
        lastH.current = c.offsetHeight;
        return null;
      });
    };
  };

  // The latest `applySettled`, for the observer below, which is set up once.
  const latest = useRef(applySettled);
  latest.current = applySettled;

  // after every render: the rows, or the limit, may just have changed
  useLayoutEffect(() => {
    const c = card.current;
    const ul = ref.current;
    if (!c || !ul) return;

    const want = computeWant();
    const swapChanged = swapKey !== lastKey.current;
    const maxChanged = want !== null && lastMaxH.current !== null && want !== lastMaxH.current;

    if (swapChanged) {
      lastKey.current = swapKey;
      const from = growing() ? c.getBoundingClientRect().height : lastH.current;
      grow.current?.cancel();
      grow.current = null;
      if (want !== null) {
        applySizing(ul, want);
        lastMaxH.current = want;
      }
      const to = c.offsetHeight;
      lastH.current = to;
      startGrow(from, to, { kind: 'smooth', duration: SWAP_GROW_MS, easing: SWAP_EASE }, want ?? ul.style.maxHeight);
      return;
    }

    if (maxChanged && resizeAnim) {
      const from = growing() ? c.getBoundingClientRect().height : lastH.current;
      grow.current?.cancel();
      grow.current = null;
      applySizing(ul, want);
      lastMaxH.current = want;
      const to = c.offsetHeight;
      lastH.current = to;
      if (resizeAnim.kind !== 'none') startGrow(from, to, resizeAnim, want);
      return;
    }

    if (!growing()) {
      if (want !== null) {
        applySizing(ul, want);
        lastMaxH.current = want;
      }
      if (tracksHeight) lastH.current = c.offsetHeight;
    } else if (want !== null) {
      targetWant.current = want;
    }
  });
  // and when the card's width changes — rows wrap onto more or fewer lines
  useEffect(() => {
    const ul = ref.current;
    if (!ul || typeof ResizeObserver === 'undefined') return undefined;
    let width = ul.clientWidth;
    let cancel = () => {};
    const resized: Measured = () => {
      if (ul.clientWidth === width) return null;
      width = ul.clientWidth;
      return latest.current();
    };
    const stop = watchSize(ul, () => {
      cancel = measuredNextFrame(resized);
    });
    // a row that opened into the list now has its real height
    const opened = () => measured(() => latest.current());
    ul.addEventListener(ROW_ENTER_END, opened);
    // a web font arriving changes what a line is
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) opened();
    });
    return () => {
      live = false;
      cancel();
      stop();
      ul.removeEventListener(ROW_ENTER_END, opened);
    };
  }, [ref]);
  useEffect(() => () => grow.current?.cancel(), []);
  // glass ends where WebGL is there (the CSS fade otherwise): glass-edges.ts
  useLayoutEffect(() => {
    const c = card.current;
    const ul = ref.current;
    if (!c || !ul) return undefined;
    return attachGlassEdges(c, ul);
  }, [ref]);

  return (
    <div
      ref={(el) => {
        card.current = el;
        if (extCardRef) extCardRef.current = el;
      }}
      className={`px-rows px-rows--scroll${fill ? ' px-rows--fill' : ''}${className ? ` ${className}` : ''}`}
    >
      <FlipRows enabled={flipOrder !== undefined} orderIds={flipOrder} swapKey={swapKey} listRef={ref}>
        <ul
          ref={(el) => {
            ref.current = el;
            if (extListRef) extListRef.current = el;
          }}
          id={id}
          className={`px-rows-scroll${listClassName ? ` ${listClassName}` : ''}`}
          data-testid={testId}
          data-row-exit={rowExit ? undefined : 'off'}
        >
          {children}
        </ul>
      </FlipRows>
    </div>
  );
}
