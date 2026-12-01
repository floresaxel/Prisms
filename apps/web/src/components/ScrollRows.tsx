import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import { useScrollFade } from './useScrollFade';

/**
 * A card of rows (`.px-rows`) that shows at most `maxRows` and scrolls the rest.
 *
 * No scroll bar: the edge with more behind it fades out inside the card
 * (`useScrollFade`) and goes out of focus as it does (a blur strip over that
 * edge). The card keeps its border and shadow — only the rows inside are masked
 * — so it reads as a bubble with a list that fades, not a list that fades away.
 *
 * The height is measured, not guessed: it is the bottom of the `maxRows`-th row,
 * so exactly that many show whatever each row's height is (a title that wraps, the
 * compact layout's two-line rows). Fewer rows than the limit: the card is just as
 * tall as its rows. The limit is written straight onto the list's style during
 * layout, so the card's height is final before anything paints.
 *
 * What counts as a row is an `li.px-trow`. A steps panel opened under a task
 * (`li.px-sub-wrap`) belongs to the row above it: it is measured with that row and
 * never counts against the limit, so opening a task's steps costs no visible task.
 * (Nor does a row that is mid-exit — `.px-row-ghost`, see row-exit.ts.)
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

/** How long the card takes to grow or shrink to a swapped-in list. */
export const SWAP_GROW_MS = 280;

function canAnimate(el: HTMLElement): boolean {
  if (typeof el.animate !== 'function') return false;
  return !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export function ScrollRows({
  testId,
  maxRows,
  swapKey,
  className,
  listClassName,
  rowExit = true,
  children,
}: {
  testId: string;
  maxRows: number;
  swapKey?: string;
  /** Added to the card (`px-rows--flush` — no border of its own, inside a panel). */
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

  const measure = () => {
    const ul = ref.current;
    if (!ul) return;
    const rows = Array.from(ul.children).filter(isRow) as HTMLElement[];
    let h = 0;
    if (rows.length > maxRows) {
      const first = ul.firstElementChild as HTMLElement;
      // the limit's last row, and the steps panel open under it, if any
      let last = rows[maxRows - 1] as HTMLElement;
      for (let next = last.nextElementSibling; next?.classList.contains('px-sub-wrap'); next = next.nextElementSibling) {
        last = next as HTMLElement;
      }
      h = last.offsetTop + last.offsetHeight - first.offsetTop;
    }
    // 0 = not over the limit, or nothing laid out to measure (jsdom, a hidden tab)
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
        latest.current();
        if (card.current && !growing()) lastH.current = card.current.offsetHeight;
      }
    });
    ro.observe(ul);
    return () => ro.disconnect();
  }, [ref]);
  useEffect(() => () => grow.current?.cancel(), []);

  return (
    <div ref={card} className={`px-rows px-rows--scroll${className ? ` ${className}` : ''}`}>
      <ul
        ref={ref}
        className={`px-rows-scroll${listClassName ? ` ${listClassName}` : ''}`}
        data-testid={testId}
        data-row-exit={rowExit ? undefined : 'off'}
      >
        {children}
      </ul>
    </div>
  );
}
