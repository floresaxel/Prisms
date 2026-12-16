/**
 * A form box whose contents change with a choice above it (the New habit dialog:
 * Habit / Time goal / Skill). `captureSwap` reads the box before the change; the
 * function it returns plays the change once the new contents are in the DOM:
 *
 *  - children that left, or now read differently, fade out where they stood;
 *  - children that arrived rise in one after the other, changed ones fade in;
 *  - children that stayed the same do not move;
 *  - the box eases to its new height, so whatever is below glides along.
 *
 * Switching again mid-way starts from the height on screen. Nothing plays under
 * `prefers-reduced-motion`.
 */
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const HEIGHT_MS = 260;
const OUT_MS = 110;
const IN_MS = 200;
const IN_DELAY_MS = 60;
const STAGGER_MS = 30;
/** Marks our own animations, so a new swap can drop them. */
const ID = 'px-swap';
const GHOST = 'data-swap-ghost';
const MOVING = 'data-swapping';

const noMotion = (): boolean =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const itemsOf = (box: HTMLElement) =>
  [...box.children].filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hasAttribute(GHOST));

function drop(el: HTMLElement): void {
  for (const a of el.getAnimations()) if (a.id === ID) a.cancel();
}

/** A picture of `el` for the fade out: out of reach, and invisible to test ids. */
function ghostOf(el: HTMLElement, box: HTMLElement): HTMLElement {
  const at = el.getBoundingClientRect();
  const from = box.getBoundingClientRect();
  const ghost = el.cloneNode(true) as HTMLElement;
  for (const n of [ghost, ...ghost.querySelectorAll('[data-testid], [id]')]) {
    n.removeAttribute('data-testid');
    n.removeAttribute('id');
  }
  ghost.setAttribute(GHOST, '');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: 'absolute',
    top: `${at.top - from.top - box.clientTop}px`,
    left: `${at.left - from.left - box.clientLeft}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    margin: '0',
    pointerEvents: 'none',
  });
  return ghost;
}

/** Read `box` (a positioned element) before its contents change; call the result right after. */
export function captureSwap(box: HTMLElement | null): () => void {
  if (!box || typeof box.animate !== 'function' || noMotion()) return () => {};
  const from = box.getBoundingClientRect().height;
  const before = new Map(
    itemsOf(box).map((el) => [el, { html: el.innerHTML, opacity: getComputedStyle(el).opacity, ghost: ghostOf(el, box) }]),
  );

  return () => {
    if (!box.isConnected) return;
    for (const old of box.querySelectorAll(`:scope > [${GHOST}]`)) old.remove();
    drop(box);
    const to = box.getBoundingClientRect().height;

    const items = itemsOf(box);
    let arrived = 0;
    for (const el of items) {
      const was = before.get(el);
      if (was && was.html === el.innerHTML) continue;
      drop(el);
      const frames = was ? { opacity: [0, 1] } : { opacity: [0, 1], transform: ['translateY(8px)', 'none'] };
      const delay = IN_DELAY_MS + (was ? 0 : STAGGER_MS * arrived++);
      el.animate(frames, { id: ID, duration: IN_MS, delay, easing: EASE, fill: 'backwards' });
    }
    for (const [el, was] of before) {
      if (items.includes(el) && was.html === el.innerHTML) continue;
      box.append(was.ghost);
      const out = was.ghost.animate({ opacity: [was.opacity, '0'] }, { id: ID, duration: OUT_MS, easing: 'ease-out', fill: 'forwards' });
      out.onfinish = () => was.ghost.remove();
    }

    if (Math.abs(to - from) < 0.5) {
      box.removeAttribute(MOVING);
      return;
    }
    box.setAttribute(MOVING, '');
    const slide = box.animate({ height: [`${from}px`, `${to}px`] }, { id: ID, duration: HEIGHT_MS, easing: EASE });
    slide.onfinish = () => box.removeAttribute(MOVING);
  };
}