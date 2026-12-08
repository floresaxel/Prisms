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
    const update = () => {
      const target = host?.current ?? el;
      const top = el.scrollTop > 1;
      const bot = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      target.style.setProperty('--px-edge-len', `${Math.min(fadePx, Math.round(el.clientHeight * MAX_SHARE))}px`);
      target.style.setProperty('--px-edge-top', top ? '1' : '0');
      target.style.setProperty('--px-edge-bot', bot ? '1' : '0');
      // Nothing to scroll: no fade and no blur AT ALL, and gone at once. (The two
      // amounts above are 0 here too, but they ease out over 240ms — which would
      // leave the old list's fade lying on a short list that has just replaced it.)
      if (el.scrollHeight - el.clientHeight > 1) target.removeAttribute('data-fade');
      else target.setAttribute('data-fade', 'off');
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const stopHandoff = handoff
      ? attachScrollHandoff(el, () => host?.current?.classList.contains('px-rows--glass') ?? false)
      : undefined;

    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    const watchRows = () => {
      if (!ro) return;
      ro.disconnect();
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    };
    watchRows();
    // rows come and go: re-watch them, and re-answer — the scroll height changed
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watchRows(); update(); });
    mo?.observe(el, { childList: true });

    return () => {
      stopHandoff?.();
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [fadePx, host, handoff]);
  return ref;
}
