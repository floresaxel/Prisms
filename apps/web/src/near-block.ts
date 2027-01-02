/**
 * Which of the Agenda's blocks the pointer is on or close to. Each wears
 * `data-near`, which is what shows a task's empty check (theme.css): the calendar
 * stays plain until someone comes to a task.
 *
 * Set on the nodes, measured once a frame at most: a pointer crossing a week
 * re-renders nothing.
 */

/** How close counts, in px from the block's edge. */
export const NEAR_PX = 14;

/** Whether (x, y) is inside the box, or within `reach` of it. */
export function isNear(box: { left: number; right: number; top: number; bottom: number }, x: number, y: number, reach = NEAR_PX): boolean {
  const dx = Math.max(box.left - x, 0, x - box.right);
  const dy = Math.max(box.top - y, 0, y - box.bottom);
  return dx * dx + dy * dy <= reach * reach;
}

/** Keeps `data-near` on the blocks under `root` true to the pointer, until the returned stop. */
export function trackNear(root: HTMLElement): () => void {
  let at: { x: number; y: number } | null = null;
  let frame = 0;
  const mark = () => {
    frame = 0;
    const p = at;
    const near = new Set<Element>();
    if (p) {
      for (const check of root.querySelectorAll('.px-cal-check')) {
        const el = check.parentElement!;
        if (isNear(el.getBoundingClientRect(), p.x, p.y)) near.add(el);
      }
      // an all-day item over several days is one bar: its title moves for the check in every piece of it
      for (const el of [...near]) {
        if (!el.classList.contains('px-cal-allday-item')) continue;
        const bid = el.getAttribute('data-bid');
        for (const piece of root.querySelectorAll('.px-cal-allday-item')) if (piece.getAttribute('data-bid') === bid) near.add(piece);
      }
    }
    for (const el of root.querySelectorAll('[data-near]')) if (!near.has(el)) el.removeAttribute('data-near');
    for (const el of near) if (!el.hasAttribute('data-near')) el.setAttribute('data-near', '');
  };
  const ask = () => {
    if (!frame) frame = requestAnimationFrame(mark);
  };
  const move = (e: PointerEvent) => {
    if (e.type === 'pointermove' && e.buttons !== 0) return; // something is being carried or sized
    at = { x: e.clientX, y: e.clientY };
    ask();
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return; // a finger leaves as it lifts: what it tapped keeps its check
    at = null;
    ask();
  };
  // the hours scroll under a pointer that stays where it is
  const scroll = () => {
    if (at) ask();
  };
  root.addEventListener('pointermove', move, { passive: true });
  root.addEventListener('pointerdown', move, { passive: true, capture: true });
  root.addEventListener('pointerleave', leave);
  root.addEventListener('scroll', scroll, { passive: true, capture: true });
  return () => {
    if (frame) cancelAnimationFrame(frame);
    root.removeEventListener('pointermove', move);
    root.removeEventListener('pointerdown', move, { capture: true });
    root.removeEventListener('pointerleave', leave);
    root.removeEventListener('scroll', scroll, { capture: true });
  };
}
