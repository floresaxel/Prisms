/**
 * Agenda calendar motion: what the week grid does on its way from one set of
 * days to the next.
 *
 *  - SLIDE (‹ / › / Today): the days scroll by. Each row renders a strip — the
 *    days leaving, then (for a jump of two pages or more) the page right next to
 *    the destination, then the destination — and the strip glides sideways so
 *    the destination comes to rest in place. The hour gutter stays put.
 *  - SIZE (1 · 3 · 5 · 7 · 2w): columns grow and shrink. Every day in either the
 *    old or the new set is rendered; the track widths ease from the old shape to
 *    the new one, so a day that is going away narrows to nothing and a day that
 *    is arriving opens up, while the ones that stay widen or narrow to fit. A
 *    whole row that arrives or leaves (the second week of "2w") unfolds or folds.
 *
 * Planning is pure (unit-tested); running is imperative — Web Animations for the
 * slide (transform only, on the compositor) and one rAF loop for the size, since
 * a grid's track widths are not something CSS can be relied on to tween. The
 * runner only ever writes inline styles React does not own, and clears them all
 * when it is done or interrupted.
 */
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';

export interface SlideMotion {
  kind: 'slide';
  id: number;
  /** +1: the days travel left (later dates arrive from the right). */
  dir: 1 | -1;
  /** Per row, the strip of dates rendered left to right. */
  rows: string[][];
  /** Day columns visible at once (the strip is wider than this). */
  perRow: number;
  /** How many columns the strip travels. */
  travel: number;
  ms: number;
}

export interface SizeCol {
  date: string;
  /** Track weight before (0 = no width) and after. */
  from: number;
  to: number;
}

export interface SizeRow {
  cols: SizeCol[];
  /** 0 when the whole row is arriving (from) or leaving (to). */
  from: number;
  to: number;
}

export interface SizeMotion {
  kind: 'size';
  id: number;
  rows: SizeRow[];
  ms: number;
}

export type CalMotion = SlideMotion | SizeMotion;

export const SLIDE_MS = 420;
/** A jump of two pages or more travels one extra page, so it takes a little longer. */
export const SLIDE_FAR_MS = 620;
export const SIZE_MS = 380;
export const EASE = 'cubic-bezier(.4, 0, .2, 1)';

/**
 * The strip each row shows while paging from `from` to `to`. `near` is the page
 * next to the destination on the side we come from — shown only for a jump of
 * two or more pages, so a long trip reads as travelling past days, not as a cut.
 */
export function planSlide(
  from: string[][],
  to: string[][],
  dir: 1 | -1,
  near: string[][] | null,
  id = 0,
): SlideMotion {
  const rows = to.map((toRow, r) => {
    const fromRow = from[r] ?? [];
    const mid = near?.[r] ?? [];
    return dir > 0 ? [...fromRow, ...mid, ...toRow] : [...toRow, ...mid, ...fromRow];
  });
  const perRow = to[0]?.length ?? 0;
  const travel = Math.max(0, (rows[0]?.length ?? 0) - perRow);
  return { kind: 'slide', id, dir, rows, perRow, travel, ms: near ? SLIDE_FAR_MS : SLIDE_MS };
}

/** Old and new days, row by row, merged into one set whose widths ease across. */
export function planSize(from: string[][], to: string[][], id = 0): SizeMotion {
  const rows: SizeRow[] = [];
  for (let r = 0; r < Math.max(from.length, to.length); r++) {
    const before = new Set(from[r] ?? []);
    const after = new Set(to[r] ?? []);
    const dates = [...new Set([...before, ...after])].sort(); // ISO dates sort as days
    rows.push({
      cols: dates.map((date) => ({ date, from: before.has(date) ? 1 : 0, to: after.has(date) ? 1 : 0 })),
      from: before.size > 0 ? 1 : 0,
      to: after.size > 0 ? 1 : 0,
    });
  }
  return { kind: 'size', id, rows, ms: SIZE_MS };
}

/** Easing for the rAF-driven size step, matching EASE closely enough by eye. */
export function easeInOut(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * The `.px-cal-days` strips under `root`: TWO per row — its day headers and
 * its (scrolling) hours — each saying which row it is in on `data-row`.
 */
const stripsIn = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('.px-cal-days')];
const colsIn = (strip: HTMLElement): HTMLElement[] => [...strip.children].filter((c): c is HTMLElement => c instanceof HTMLElement);

/**
 * `[motion, start]`: render `motion`'s rows while it is set; call `start(plan)`
 * with a plan from `planSlide` / `planSize` (its `id` is assigned here). The
 * motion clears itself when it finishes, and a new `start` cuts the running one
 * off where it is going.
 */
export function useCalMotion(rootRef: RefObject<HTMLElement | null>): [CalMotion | null, (plan: CalMotion) => void] {
  const [motion, setMotion] = useState<CalMotion | null>(null);
  const nextId = useRef(1);

  const start = useCallback((plan: CalMotion) => {
    if (prefersReducedMotion()) return;
    setMotion({ ...plan, id: nextId.current++ });
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!motion || !root) return;
    const id = motion.id;
    let ended = false;
    const strips = stripsIn(root);
    const cleanups: (() => void)[] = [];
    const finish = () => {
      if (ended) return;
      ended = true;
      // Re-render into the resting layout FIRST, then drop the animation styles
      // — both before the next paint, so the hand-off never shows a frame of
      // either the strip snapped back or the resting grid still offset.
      flushSync(() => setMotion((m) => (m?.id === id ? null : m)));
      for (const c of cleanups) c();
    };

    if (motion.kind === 'slide') {
      const span = `${motion.travel * 100}%`;
      const [a, b] = motion.dir > 0 ? ['0%', `-${span}`] : [`-${span}`, '0%'];
      const anims: Animation[] = [];
      for (const strip of strips) {
        for (const col of colsIn(strip)) {
          anims.push(
            col.animate([{ transform: `translateX(${a})` }, { transform: `translateX(${b})` }], {
              duration: motion.ms,
              easing: EASE,
              fill: 'forwards',
            }),
          );
        }
      }
      cleanups.push(() => anims.forEach((x) => x.cancel()));
      if (anims[0]) anims[0].finished.then(finish, () => undefined);
      else finish();
    } else {
      const rows = motion.rows;
      // a row that arrives or leaves folds its height; measure it at full size first
      const gridOf = (s: HTMLElement) => s.closest<HTMLElement>('.px-cal-grid');
      const rowOf = (s: HTMLElement, i: number) => (s.dataset.row === undefined ? i : Number(s.dataset.row));
      const heights = strips.map((s) => gridOf(s)?.offsetHeight ?? 0);
      const frame = (e: number) => {
        strips.forEach((strip, i) => {
          const row = rows[rowOf(strip, i)];
          if (!row) return;
          strip.style.gridTemplateColumns = row.cols
            .map((c) => `minmax(0, ${(c.from + (c.to - c.from) * e).toFixed(4)}fr)`)
            .join(' ');
          colsIn(strip).forEach((col, i) => {
            const c = row.cols[i];
            if (c && c.from !== c.to) col.style.opacity = String(c.from + (c.to - c.from) * e);
          });
          const grid = gridOf(strip);
          if (grid && row.from !== row.to) {
            const k = row.from + (row.to - row.from) * e;
            grid.style.height = `${heights[i]! * k}px`;
            grid.style.opacity = String(k);
            grid.style.marginTop = `${-12 * (1 - k)}px`; // the rows' flex gap folds too
          }
        });
      };
      strips.forEach((s) => s.classList.add('px-cal-days--sizing'));
      frame(0);
      const t0 = performance.now();
      let raf = 0;
      const tick = (now: number) => {
        const t = (now - t0) / motion.ms;
        frame(easeInOut(t));
        if (t >= 1) finish();
        else raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      cleanups.push(() => {
        cancelAnimationFrame(raf);
        for (const strip of strips) {
          strip.classList.remove('px-cal-days--sizing');
          strip.style.gridTemplateColumns = '';
          for (const col of colsIn(strip)) col.style.opacity = '';
          const grid = strip.closest<HTMLElement>('.px-cal-grid');
          if (grid) {
            grid.style.height = '';
            grid.style.opacity = '';
            grid.style.marginTop = '';
          }
        }
      });
    }

    return () => {
      // interrupted (a newer motion, or unmount): stop where it is, styles off
      if (!ended) {
        ended = true;
        for (const c of cleanups) c();
      }
    };
  }, [motion, rootRef]);

  return [motion, start];
}
