import { useLayoutEffect, useRef, type RefObject } from 'react';

import { attachScrollHandoff } from '../scroll-handoff';

/**
 * A scroller with no scroll bar says "there is more this way" itself: the edge
 * with more behind it fades out and blurs. Sets, straight on the element — or on
 * `host`, when the CSS that uses them lives on an ancestor (the card around a
 * list, whose blur strips and whose list's mask both read them; custom properties
 * inherit):
 *   `--px-edge-len`  how long the fade is (a length, the same for both ends)
 *   `--px-edge-top` / `--px-edge-bot`  how much of it shows: 1 while there is more
 *                    that way, 0 where that end is reached
 * The CSS registers the two amounts as numbers and transitions them
 * (`.px-rows--scroll`), so the fade eases in as an end is left and out as it is
 * reached rather than snapping. A list too short to scroll is marked
 * `data-fade="off"` on the same element, which drops the fade and blur outright. Straight on the element because a scroll handler
 * re-rendering React would be far too heavy.
 *
 * It follows the scroll position, the element's own size (window resized, the row
 * limit changing) and its rows (added, removed, wrapping onto another line).
 *
 * (The sidebar nav fades the same way in `Layout.tsx`, with its own fixed 44 px
 * and `--px-fade-*` lengths that switch instantly — other names on purpose: a
 * registered property is registered for the whole page.) The length here is
 * `fadePx` at most, and held to `MAX_SHARE` of the element's height, so a very
 * short list — where both ends can be fading at once — still has rows that are
 * plainly readable between them.
 */
const MAX_SHARE = 0.3;

export function useScrollFade<T extends HTMLElement>(
  fadePx = 72,
  host?: RefObject<HTMLElement | null>,
  options?: { handoff?: boolean },
) {
  const handoff = options?.handoff ?? false;
  const ref = useRef<T>(null);
  // before paint, so the first frame already has its fade (not one frame without it)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let lastLen = '';
    let lastTop = '';
    let lastBot = '';
    let lastOff: boolean | null = null;
    let raf = 0;

    const update = () => {
      raf = 0;
      const target = host?.current ?? el;
      const top = el.scrollTop > 1 ? '1' : '0';
      const bot = el.scrollTop + el.clientHeight < el.scrollHeight - 1 ? '1' : '0';
      const len = `${Math.min(fadePx, Math.round(el.clientHeight * MAX_SHARE))}px`;
      const off = !(el.scrollHeight - el.clientHeight > 1);
      if (len !== lastLen) {
        lastLen = len;
        target.style.setProperty('--px-edge-len', len);
      }
      if (top !== lastTop) {
        lastTop = top;
        target.style.setProperty('--px-edge-top', top);
      }
      if (bot !== lastBot) {
        lastBot = bot;
        target.style.setProperty('--px-edge-bot', bot);
      }
      // Nothing to scroll: no fade and no blur AT ALL, and gone at once. (The two
      // amounts above are 0 here too, but they ease out over 240ms — which would
      // leave the old list's fade lying on a short list that has just replaced it.)
      if (off !== lastOff) {
        lastOff = off;
        if (off) target.setAttribute('data-fade', 'off');
        else target.removeAttribute('data-fade');
      }
    };

    const schedule = () => {
      if (typeof requestAnimationFrame === 'function') {
        if (!raf) raf = requestAnimationFrame(update);
      } else {
        update();
      }
    };

    const runNow = () => {
      if (raf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      update();
    };

    update();
    el.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    const stopHandoff = handoff
      ? attachScrollHandoff(el, () => host?.current?.classList.contains('px-rows--glass') ?? false)
      : undefined;

    // The element's size, and each row's: a row that grows once the element is at its
    // height limit (a title wrapping, the typeface arriving) changes only the scroll height.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    const watchRows = () => {
      for (const row of Array.from(el.children)) ro?.observe(row);
    };
    ro?.observe(el);
    watchRows();
    // rows come and go: re-answer — the scroll height changed
    const mo =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            for (const r of records) for (const n of Array.from(r.removedNodes)) if (n instanceof Element) ro?.unobserve(n);
            watchRows();
            runNow();
          });
    mo?.observe(el, { childList: true });

    return () => {
      stopHandoff?.();
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      el.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [fadePx, host, handoff]);
  return ref;
}
