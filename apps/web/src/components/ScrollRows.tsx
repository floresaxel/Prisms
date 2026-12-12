import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import { attachGlassEdges } from '../glass-edges';
import { ROW_ENTER_CLASS, ROW_ENTER_END } from '../row-exit';
import { useScrollFade } from './useScrollFade';

/**
 * A card of rows (`.px-rows`) that shows at most `maxRows` and scrolls the rest.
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
 * A "row" is an `li.px-trow`; the first one sets what a line is (see twoLineRow).
 *
 * `swapKey` names what the card is showing. When it changes — another list put
 * in its place — the card grows or shrinks from its old height to its new one
 * rather than jumping (its overflow is already hidden, so the rows are clipped
 * while it moves).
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
function lineHeightOf(el: HTMLElement, probeHost: HTMLElement): number {
  const cs = getComputedStyle(el);
  const stated = parseFloat(cs.lineHeight);
  if (stated > 0) return stated;
  const known = normalLine.get(cs.font);
  if (known !== undefined) return known;
  const probe = document.createElement('span');
  probe.textContent = 'Ag';
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};line-height:normal`;
  probeHost.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  if (!(h > 0)) return NaN; // not laid out (a folded list): measured again once it shows
  normalLine.set(cs.font, h);
  return h;
}

/** `normal` line heights already measured, by font — forgotten when a web font arrives and changes them. */
const normalLine = new Map<string, number>();
if (typeof document !== 'undefined') document.fonts?.addEventListener?.('loadingdone', () => normalLine.clear());

/**
 * A two-line row's height for this list (NaN if it can't be told), from the
 * shape of its first row rather than from what its rows happen to hold: that
 * row as it is, but with its title on ONE line (any wrapped lines taken off) —
 * and, when it has no second line of its own (a meta line, `.px-t-meta` /
 * `.px-ag-row-sub`), one more title line added. So a list whose rows are a
 * title over a meta line budgets exactly such rows, padding, chips and gaps and
 * all, and a list of bare titles budgets them a second line each.
 */
function twoLineRow(row: HTMLElement, probeHost: HTMLElement): number {
  const rowH = row.getBoundingClientRect().height;
  if (!(rowH > 0)) return NaN; // not laid out (a folded list): measured again once it shows
  const title = row.querySelector<HTMLElement>('.px-t-title, .px-ag-row-title');
  const line = lineHeightOf(title ?? row, probeHost);
  if (!(line > 0)) return NaN;
  const titleLines = title ? Math.max(1, Math.round(title.getBoundingClientRect().height / line)) : 1;
  const hasSecond = row.querySelector('.px-t-meta, .px-ag-row-sub') !== null;
  return rowH - (titleLines - 1) * line + (hasSecond ? 0 : line);
}

/** How long the card takes to grow or shrink to a swapped-in list. */
export const SWAP_GROW_MS = 280;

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
  maxRows,
  swapKey,
  className,
  listClassName,
  rowExit = true,
  children,
}: {
  testId: string;
  /** The list's DOM id (what a fold button's `aria-controls` points at). */
  id?: string;
  maxRows: number;
  swapKey?: string;
  /** Added to the card (`px-rows--flush` — no border of its own, inside a panel; `px-rows--muted`; `px-hide` while folded). */
  className?: string;
  /** Added to the list (`<ul>`). */
  listClassName?: string;
  /** false while the whole list is being replaced: its old rows go without an exit each. */
  rowExit?: boolean;
  children: ReactNode;
}) {
  // the fade lengths live on the card: its list masks itself by them and its two
  // blur strips (CSS ::before / ::after) are as tall as them
  const card = useRef<HTMLDivElement>(null);
  const ref = useScrollFade<HTMLUListElement>(72, card);
  // the card's height as last laid out, the key it was showing, and its grow/shrink
  const lastH = useRef<number | null>(null);
  const lastKey = useRef(swapKey);
  const grow = useRef<Animation | null>(null);
  const lastMeasureSig = useRef<string>('');
  const lastFirstRow = useRef<HTMLElement | undefined>(undefined);

  const measure = (force = false) => {
    const ul = ref.current;
    if (!ul) return;
    const kids = Array.from(ul.children);
    const first = kids.find(isSettledRow) as HTMLElement | undefined;
    // the only rows are still opening: their height says nothing yet, keep the limit (measured again when they're open)
    if (!first && kids.some(isRow)) return;
    const sig = `${maxRows}|${ul.clientWidth}|${first ? 1 : 0}`;
    if (!force && sig === lastMeasureSig.current && first === lastFirstRow.current) return;
    // room for maxRows two-line rows, whatever the rows there now happen to be
    const h = first && card.current ? Math.round(maxRows * twoLineRow(first, card.current)) : NaN;
    // only cache the signature when we got a valid measurement (or there are no rows);
    // folded lists (`px-hide`) yield NaN and must be re-measured once visible
    if (!first || h > 0) {
      lastMeasureSig.current = sig;
      lastFirstRow.current = first;
    }
    // no rows, or nothing to measure them by (jsdom): no limit
    const want = h > 0 ? `${h}px` : '';
    if (ul.style.maxHeight !== want) ul.style.maxHeight = want;
  };

  const growing = () => grow.current !== null && grow.current.playState === 'running';

  // The latest `measure`, for the observer below, which is set up once.
  const latest = useRef(measure);
  latest.current = measure;

  // after every render: the rows, or the limit, may just have changed
  useLayoutEffect(() => {
    measure();
    const c = card.current;
    if (!c) return;
    if (swapKey === lastKey.current) {
      if (!growing()) lastH.current = c.offsetHeight;
      return;
    }
    // another list: grow or shrink to it, from wherever the card is right now
    lastKey.current = swapKey;
    const from = growing() ? c.getBoundingClientRect().height : lastH.current;
    grow.current?.cancel();
    grow.current = null;
    const to = c.offsetHeight;
    lastH.current = to;
    if (from === null || Math.abs(from - to) < 1 || !canAnimate(c)) return;
    grow.current = c.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: SWAP_GROW_MS,
      easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
    });
  });
  // and when the card's width changes — rows wrap onto more or fewer lines
  useEffect(() => {
    const ul = ref.current;
    if (!ul || typeof ResizeObserver === 'undefined') return undefined;
    let width = ul.clientWidth;
    const ro = new ResizeObserver(() => {
      if (ul.clientWidth !== width) {
        width = ul.clientWidth;
        latest.current(true);
        if (card.current && !growing()) lastH.current = card.current.offsetHeight;
      }
    });
    ro.observe(ul);
    // a row that opened into the list now has its real height
    const opened = () => latest.current(true);
    ul.addEventListener(ROW_ENTER_END, opened);
    // a web font arriving changes what a line is
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) latest.current(true);
    });
    return () => {
      live = false;
      ro.disconnect();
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
    <div ref={card} className={`px-rows px-rows--scroll${className ? ` ${className}` : ''}`}>
      <ul
        ref={ref}
        id={id}
        className={`px-rows-scroll${listClassName ? ` ${listClassName}` : ''}`}
        data-testid={testId}
        data-row-exit={rowExit ? undefined : 'off'}
      >
        {children}
      </ul>
    </div>
  );
}
