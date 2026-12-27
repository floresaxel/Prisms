/**
 * Drag a task's row onto another project's group (Tasks › Project and Date). A copy
 * of the line follows the pointer from where it was taken hold of, the group under it
 * lights up, and near the top or bottom of the page the list scrolls. Escape puts it
 * back. A group takes drops when it carries `data-drop-project`.
 *
 * The mouse only: on a touch screen the same press scrolls the page, and the opened
 * task has a project picker.
 */
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

import type { Node } from '@prisms/core';

const START_PX = 5;
const EDGE_PX = 64;
const MAX_STEP = 14;
const GHOST_W = 320;
/** What keeps its own press inside a row; its title does not (`data-row-title`), a row is taken by it. */
const CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [data-no-drag]';

function ghostOf(line: HTMLElement, width: number): HTMLElement {
  const ghost = line.cloneNode(true) as HTMLElement;
  for (const el of [ghost, ...ghost.querySelectorAll<HTMLElement>('[data-testid], [id]')]) {
    el.removeAttribute('data-testid');
    el.removeAttribute('id');
  }
  ghost.classList.add('px-tl-ghost');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.width = `${width}px`;
  return ghost;
}

export function useRowDrag(onDrop: (task: Node, projectId: string) => void): (e: ReactPointerEvent<HTMLElement>, task: Node) => void {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  const abort = useRef<(() => void) | null>(null);
  useEffect(() => () => abort.current?.(), []);

  return useCallback((e, task) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const line = e.currentTarget;
    if (!(e.target instanceof Element) || !line.contains(e.target)) return;
    const control = e.target.closest(CONTROLS);
    if (control && line.contains(control) && !control.hasAttribute('data-row-title')) return;
    const box = line.getBoundingClientRect();
    const grip = { x: Math.min(e.clientX - box.left, GHOST_W - 20), y: e.clientY - box.top };
    const start = { x: e.clientX, y: e.clientY };
    const at = { ...start };
    const scroller = line.closest<HTMLElement>('.px-content');
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;
    let raf = 0;

    const aim = () => {
      const hit = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-drop-project]') ?? null;
      if (hit === over) return;
      over?.removeAttribute('data-over');
      hit?.setAttribute('data-over', '');
      over = hit;
    };
    const scroll = () => {
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const past = at.y < r.top + EDGE_PX ? at.y - r.top - EDGE_PX : at.y > r.bottom - EDGE_PX ? at.y - r.bottom + EDGE_PX : 0;
        if (past !== 0) {
          scroller.scrollTop += Math.max(-MAX_STEP, Math.min(MAX_STEP, past / 4));
          aim();
        }
      }
      raf = requestAnimationFrame(scroll);
    };
    const move = (m: PointerEvent) => {
      at.x = m.clientX;
      at.y = m.clientY;
      if (!ghost) {
        if (Math.hypot(at.x - start.x, at.y - start.y) < START_PX) return;
        ghost = ghostOf(line, Math.min(box.width, GHOST_W));
        document.body.append(ghost);
        line.dataset.lifted = '';
        document.documentElement.classList.add('px-tl-dragging');
        window.getSelection()?.removeAllRanges();
        raf = requestAnimationFrame(scroll);
      }
      ghost.style.transform = `translate(${at.x - grip.x}px, ${at.y - grip.y}px)`;
      aim();
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc, true);
      cancelAnimationFrame(raf);
      over?.removeAttribute('data-over');
      ghost?.remove();
      delete line.dataset.lifted;
      document.documentElement.classList.remove('px-tl-dragging');
      abort.current = null;
    };
    const end = (keep: boolean) => {
      const was = ghost !== null;
      const to = over?.dataset.dropProject;
      stop();
      if (!was) return;
      // the release also fires a click, which would open the row
      const swallow = (c: MouseEvent) => {
        c.preventDefault();
        c.stopPropagation();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 60);
      if (keep && to) drop.current(task, to);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const esc = (k: KeyboardEvent) => {
      if (k.key !== 'Escape' || !ghost) return;
      k.preventDefault();
      k.stopPropagation();
      end(false);
    };
    abort.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc, true);
  }, []);
}
