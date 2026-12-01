import { useEffect, useRef, type RefObject } from 'react';

/**
 * A scroller with no scroll bar says "there is more this way" itself: the edge
 * with more behind it fades out. Sets `--px-fade-top` / `--px-fade-bot` (a length,
 * or 0 where that end is reached) straight on the element — or on `host`, when
 * the CSS that uses them lives on an ancestor (the card around a list, whose
 * blur strips and whose list's mask both read them; custom properties inherit).
 * Straight on the element because a scroll handler re-rendering React would be far
 * too heavy.
 *
 * It follows the scroll position, the element's own size (window resized, the row
 * limit changing) and its rows (added, removed, wrapping onto another line).
 *
 * The sidebar nav does the same with a fixed 44 px in `Layout.tsx`. This one takes
 * the length (`fadePx`, the longest it gets) and holds it to `MAX_SHARE` of the
 * element's height, so a very short list — where both ends can be fading at once —
 * still has rows that are plainly readable between them.
 */
const MAX_SHARE = 0.3;

export function useScrollFade<T extends HTMLElement>(fadePx = 72, host?: RefObject<HTMLElement | null>) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => {
      const target = host?.current ?? el;
      const top = el.scrollTop > 1;
      const bot = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const len = `${Math.min(fadePx, Math.round(el.clientHeight * MAX_SHARE))}px`;
      target.style.setProperty('--px-fade-top', top ? len : '0px');
      target.style.setProperty('--px-fade-bot', bot ? len : '0px');
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);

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
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [fadePx, host]);
  return ref;
}
