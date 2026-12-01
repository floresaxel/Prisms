import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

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
 * tall as its rows.
 *
 * What counts as a row is an `li.px-trow`. A steps panel opened under a task
 * (`li.px-sub-wrap`) belongs to the row above it: it is measured with that row and
 * never counts against the limit, so opening a task's steps costs no visible task.
 * (Nor does a row that is mid-exit — `.px-row-ghost`, see row-exit.ts.)
 *
 * `testId` goes on the `<ul>`, where the rows are — the same element the tests
 * and the `li` locators have always used.
 */
const isRow = (el: Element) => el.classList.contains('px-trow') && !el.classList.contains('px-row-ghost');
export function ScrollRows({ testId, maxRows, children }: { testId: string; maxRows: number; children: ReactNode }) {
  // the fade lengths live on the card: its list masks itself by them and its two
  // blur strips (CSS ::before / ::after) are as tall as them
  const card = useRef<HTMLDivElement>(null);
  const ref = useScrollFade<HTMLUListElement>(72, card);
  const [height, setHeight] = useState<number | null>(null);

  const measure = () => {
    const ul = ref.current;
    if (!ul) return;
    const rows = Array.from(ul.children).filter(isRow) as HTMLElement[];
    if (rows.length <= maxRows) {
      setHeight(null);
      return;
    }
    const first = ul.firstElementChild as HTMLElement;
    // the limit's last row, and the steps panel open under it, if any
    let last = rows[maxRows - 1] as HTMLElement;
    for (let next = last.nextElementSibling; next?.classList.contains('px-sub-wrap'); next = next.nextElementSibling) {
      last = next as HTMLElement;
    }
    const h = last.offsetTop + last.offsetHeight - first.offsetTop;
    // 0 = nothing laid out to measure (jsdom, a hidden tab): do not clamp to nothing
    setHeight(h > 0 ? h : null);
  };

  // The latest `measure`, for the observer below, which is set up once.
  const latest = useRef(measure);
  latest.current = measure;

  // after every render: the rows, or the limit, may just have changed
  useLayoutEffect(measure);
  // and when the card's width changes — rows wrap onto more or fewer lines
  useEffect(() => {
    const ul = ref.current;
    if (!ul || typeof ResizeObserver === 'undefined') return undefined;
    let width = ul.clientWidth;
    const ro = new ResizeObserver(() => {
      if (ul.clientWidth !== width) {
        width = ul.clientWidth;
        latest.current();
      }
    });
    ro.observe(ul);
    return () => ro.disconnect();
  }, [ref]);

  return (
    <div ref={card} className="px-rows px-rows--scroll">
      <ul ref={ref} className="px-rows-scroll" data-testid={testId} style={height === null ? undefined : { maxHeight: height }}>
        {children}
      </ul>
    </div>
  );
}
