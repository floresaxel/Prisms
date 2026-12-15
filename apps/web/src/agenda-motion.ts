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
 *    is arriving opens up, while the ones that stay widen or narrow to fit.
 *  - A whole row that arrives or leaves (the second week of "2w") slides up over
 *    the bottom of the row that stays, or back down off it. The row that stays
 *    keeps the taller of its two heights for the whole motion (theme.css
 *    `.px-cal-rows--rise`), so nothing is resized while it plays: the moving row
 *    is a transform on the compositor, and the one change of height at either
 *    end happens under it, out of sight.
 *
 * Planning is pure (unit-tested); running is imperative — Web Animations for the
 * slide and the rising row (transform only, on the compositor) and one rAF loop
 * for column widths, only on rows whose days actually change width, since a
 * grid's track widths are not something CSS can be relied on to tween. The
 * runner only ever writes inline styles and classes React does not own, and
 * clears them all when it is done or interrupted.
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
  /** How tall each row's scrolling window was before (px): where a rising row's motion starts from. */
  fromView: number;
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

/**
 * Old and new days, row by row, merged into one set whose widths ease across.
 * A row that only arrives or only leaves moves as a whole, so its own days hold
 * their width (1 → 1) and nothing in it is tweened. `fromView` is the height of
 * each row's scrolling window before the change.
 */
export function planSize(from: string[][], to: string[][], fromView = 0, id = 0): SizeMotion {
  const rows: SizeRow[] = [];
  for (let r = 0; r < Math.max(from.length, to.length); r++) {
    const before = new Set(from[r] ?? []);
    const after = new Set(to[r] ?? []);
    const whole = before.size === 0 || after.size === 0;
    const dates = [...new Set([...before, ...after])].sort(); // ISO dates sort as days
    rows.push({
      cols: dates.map((date) => (whole ? { date, from: 1, to: 1 } : { date, from: before.has(date) ? 1 : 0, to: after.has(date) ? 1 : 0 })),
      from: before.size > 0 ? 1 : 0,
      to: after.size > 0 ? 1 : 0,
    });
  }
  return { kind: 'size', id, rows, fromView, ms: SIZE_MS };
}

/** Rows whose days change width (and so need their tracks eased frame by frame). */
export function tweenedRows(m: SizeMotion): number[] {
  return m.rows.flatMap((row, r) => (row.cols.some((c) => c.from !== c.to) ? [r] : []));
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
      const done: Promise<unknown>[] = [];

      // A row arriving or leaving slides over / off the bottom of the one that
      // stays — a transform, on the compositor. The CSS keeps every height put
      // until the end (see `.px-cal-rows--rise`), so no frame lays anything out.
      const rowsEl = root.querySelector<HTMLElement>('.px-cal-rows');
      if (rowsEl && rows.some((row) => row.from !== row.to)) {
        const grids = [...rowsEl.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
        rowsEl.style.setProperty('--px-rise-from', `${motion.fromView}px`);
        rowsEl.classList.add('px-cal-rows--rise');
        const off = 'translateY(100%)'; // just below the clipped bottom edge
        const anims: Animation[] = [];
        rows.forEach((row, r) => {
          const grid = grids[r];
          if (!grid) return;
          if (row.from === row.to) {
            grid.classList.add('px-cal-grid--hold');
            return;
          }
          grid.classList.add('px-cal-grid--rise');
          if (typeof grid.animate !== 'function') return;
          const [a, b] = row.to ? [off, 'none'] : ['none', off];
          anims.push(grid.animate([{ transform: a }, { transform: b }], { duration: motion.ms, easing: EASE, fill: 'forwards' }));
        });
        done.push(...anims.map((x) => x.finished));
        cleanups.push(() => {
          anims.forEach((x) => x.cancel());
          rowsEl.classList.remove('px-cal-rows--rise');
          rowsEl.style.removeProperty('--px-rise-from');
          for (const g of grids) g.classList.remove('px-cal-grid--hold', 'px-cal-grid--rise');
        });
      }

      // Only rows whose days change width ease their tracks, frame by frame.
      const tweened = new Set(tweenedRows(motion));
      const sizing = strips.filter((s, i) => tweened.has(s.dataset.row === undefined ? i : Number(s.dataset.row)));
      if (sizing.length > 0) {
        const stripCols = sizing.map((strip) => ({
          strip,
          row: rows[Number(strip.dataset.row ?? 0)],
          cols: colsIn(strip),
        }));
        const frame = (e: number) => {
          for (let s = 0; s < stripCols.length; s++) {
            const { strip, row, cols } = stripCols[s]!;
            if (!row) continue;
            strip.style.gridTemplateColumns = row.cols
              .map((c) => `minmax(0, ${(c.from + (c.to - c.from) * e).toFixed(4)}fr)`)
              .join(' ');
            for (let i = 0; i < cols.length; i++) {
              const c = row.cols[i];
              if (c && c.from !== c.to) cols[i]!.style.opacity = String(c.from + (c.to - c.from) * e);
            }
          }
        };
        for (const s of sizing) s.classList.add('px-cal-days--sizing');
        frame(0);
        let raf = 0;
        done.push(
          new Promise<void>((resolve) => {
            const t0 = performance.now();
            const tick = (now: number) => {
              const t = (now - t0) / motion.ms;
              frame(easeInOut(t));
              if (t >= 1) resolve();
              else raf = requestAnimationFrame(tick);
            };
            raf = requestAnimationFrame(tick);
          }),
        );
        cleanups.push(() => {
          cancelAnimationFrame(raf);
          for (const { strip, cols } of stripCols) {
            strip.classList.remove('px-cal-days--sizing');
            strip.style.gridTemplateColumns = '';
            for (const col of cols) col.style.opacity = '';
          }
        });
      }

      if (done.length > 0) Promise.all(done).then(finish, () => undefined);
      else queueMicrotask(finish);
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
