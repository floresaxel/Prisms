/**
 * Shared by the details cards — a task's (`TaskDetail`) and a project's
 * (`ProjectDetailPanel`, Plan › Projects) — so both open, grow and size their
 * titles the same way.
 */
import { useLayoutEffect, useRef } from 'react';

/** Grow or shrink a textarea to exactly its content: as many rows as the text wraps to. */
export function fitHeight(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  // border-box sizing: the content's scroll height plus the borders
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

/**
 * The card opens centred, then STAYS where it opened: as Details grows the card
 * grows DOWN, not out from its middle (a centred box that gets taller moves its
 * top up by half of every line). Measured once per task — the body is keyed by
 * task, so moving to another task re-centres the card for it.
 *
 * The top is handed to the scrim as a spacer (`--px-td-top`, a `::before` that may
 * shrink — theme.css), not as a margin: once the card reaches the bottom of the
 * window the spacer gives way and the card rises into the room above it, and only
 * when the card fills the window does Details start scrolling. A data attribute,
 * not a class: Modal owns the scrim's `className` and rewrites it on close, which
 * would snap the card back to the centre while it fades out.
 */
export function usePinnedTop() {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = body.current?.closest<HTMLElement>('.px-modal');
    const scrim = card?.parentElement;
    if (!card || !scrim) return undefined;
    delete scrim.dataset.tdPinned;
    // offsetTop is layout, unaffected by the opening rise's transform
    const top = card.offsetTop - (parseFloat(getComputedStyle(scrim).paddingTop) || 0);
    scrim.style.setProperty('--px-td-top', `${Math.max(0, top)}px`);
    scrim.dataset.tdPinned = '';
    // What the card holds can still settle after its first frame (the rich editor
    // swapping in, the title fitting its lines, the typeface arriving): until it is
    // first touched, keep it centred on the height it has now. From then on it stays
    // put and grows down.
    if (typeof ResizeObserver === 'undefined') return undefined;
    const centre = () => {
      const cs = getComputedStyle(scrim);
      const room = scrim.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
      scrim.style.setProperty('--px-td-top', `${Math.max(0, Math.round((room - card.offsetHeight) / 2))}px`);
    };
    const ro = new ResizeObserver(centre);
    ro.observe(card);
    const settle = () => {
      ro.disconnect();
      card.removeEventListener('pointerdown', settle, true);
      card.removeEventListener('keydown', settle, true);
    };
    card.addEventListener('pointerdown', settle, true);
    card.addEventListener('keydown', settle, true);
    return settle;
  }, []);
  return body;
}
