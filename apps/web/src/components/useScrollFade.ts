import { useLayoutEffect, useRef, type RefObject } from 'react';

import { OVERFLOW_EVENT, type Overflow } from '../glass-edges';
import { attachScrollHandoff } from '../scroll-handoff';
import { measured, measuredNextFrame, measuredSoon, watchWindow, type Measured } from '../shared-observers';

/**
 * A scroller with no scroll bar says "there is more this way" itself: the edge
 * with more behind it fades out and blurs. Sets, straight on the element — or on
 * `host`, when the CSS that uses them lives on its parent (the card around a list,
 * whose blur strips and whose list's mask both read them: the amounts are passed
 * on by name in theme.css, to those two only, so an ease never restyles the rows):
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
 * limit changing) and its rows (added, removed, wrapping onto another line). Every
 * list on the page is measured in one go and written to after, so a screen of them
 * is laid out once rather than once a list.
 *
 * It also knows first when a list starts or stops having something to scroll, and so
 * is what turns on and off all that needs only then: the wheel and touch hand-off
 * (`handoff`; a listener that may stop the browser's own scrolling holds the page's
 * scroll up over a three-row list too) and, told by an event, the glass (glass-edges.ts).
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
    let cancel = () => {};

    let stopHandoff: (() => void) | undefined;
    const listen = (want: boolean) => {
      if (want && !stopHandoff) stopHandoff = attachScrollHandoff(el, () => host?.current?.classList.contains('px-rows--glass') ?? false);
      else if (!want) {
        stopHandoff?.();
        stopHandoff = undefined;
      }
    };

    const look = (by: Overflow['by']): Measured => () => {
      const { scrollTop, clientHeight, scrollHeight } = el;
      const top = scrollTop > 1 ? '1' : '0';
      const bot = scrollTop + clientHeight < scrollHeight - 1 ? '1' : '0';
      const len = `${Math.min(fadePx, Math.round(clientHeight * MAX_SHARE))}px`;
      const off = !(scrollHeight - clientHeight > 1);
      if (len === lastLen && top === lastTop && bot === lastBot && off === lastOff) return null;
      return () => {
        const target = host?.current ?? el;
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
        // a list not laid out (folded, or a test's) says nothing about whether it scrolls
        if (handoff) listen(!off || clientHeight === 0);
        // Nothing to scroll: no fade and no blur AT ALL, and gone at once. (The two
        // amounts above are 0 here too, but they ease out over 240ms — which would
        // leave the old list's fade lying on a short list that has just replaced it.)
        if (off !== lastOff) {
          lastOff = off;
          if (off) target.setAttribute('data-fade', 'off');
          else target.removeAttribute('data-fade');
          el.dispatchEvent(new CustomEvent<Overflow>(OVERFLOW_EVENT, { detail: { overflows: !off, by } }));
        }
      };
    };
    const bySize = look('size');
    const byRows = look('rows');

    const schedule = () => {
      if (typeof requestAnimationFrame === 'function') cancel = measuredNextFrame(bySize);
      else measured(bySize);
    };

    // before paint, but once every list mounting with this one is there to be measured with it
    if (handoff) listen(true);
    const cancelFirst = measuredSoon(byRows);
    el.addEventListener('scroll', schedule, { passive: true });
    const stopWindow = watchWindow(schedule);

    // The element's size, and each row's: a row that grows once the element is at its
    // height limit (a title wrapping, the typeface arriving) changes only the scroll height.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    for (const row of Array.from(el.children)) ro?.observe(row);
    // rows come and go: re-answer — the scroll height changed
    const mo =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            // (by where each one is now: a row that was moved is both removed and added)
            for (const r of records) {
              for (const list of [r.removedNodes, r.addedNodes]) {
                for (const n of Array.from(list)) {
                  if (!(n instanceof Element)) continue;
                  if (n.parentNode === el) ro?.observe(n);
                  else ro?.unobserve(n);
                }
              }
            }
            cancel();
            measured(byRows);
          });
    mo?.observe(el, { childList: true });

    return () => {
      cancelFirst();
      cancel();
      listen(false);
      el.removeEventListener('scroll', schedule);
      stopWindow();
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [fadePx, host, handoff]);
  return ref;
}
