/**
 * Drag a task onto My Day's hours: from its row, or its block to another time. Over the
 * hours, a slot shows where it would land and how long it takes, on five minutes; anywhere
 * else a small label follows the pointer. A block let go off the hours has no time any
 * more. Escape puts it back.
 *
 * The mouse only: on a touch screen the same press scrolls the page, and the opened task
 * has a time to pick.
 */
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { snapDrop, type Span } from '../myday-page';
import { ignoreReleaseClick } from '../release-click';
import { shortMinutes } from '../tasks-page';

const START_PX = 5;
/** How far past the hours' box still counts as over them. */
const REACH = { x: 12, y: 10 };
/** What keeps its own press inside a row; its title does not (`data-row-title`), a row is taken by it. */
const CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [data-no-drag]';

export interface HoursNow {
  range: Span;
  at: number;
  timeText: (minute: number) => string;
}

export interface Held {
  id: string;
  title: string;
  minutes: number;
}

export function useHoursDrag(
  box: RefObject<HTMLDivElement | null>,
  hours: RefObject<HoursNow>,
  onDrop: (taskId: string, minute: number | null) => void,
): (e: ReactPointerEvent<HTMLElement>, held: Held, from: 'row' | 'hours') => void {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  const abort = useRef<(() => void) | null>(null);
  useEffect(() => () => abort.current?.(), []);

  return useCallback(
    (e, held, origin) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const source = e.currentTarget;
      if (!(e.target instanceof Element) || !source.contains(e.target)) return;
      if (origin === 'row') {
        const control = e.target.closest(CONTROLS);
        if (control && source.contains(control) && !control.hasAttribute('data-row-title')) return;
      }
      const start = { x: e.clientX, y: e.clientY };
      // a block is held where it was taken; a row, by its top
      const grip = origin === 'hours' ? e.clientY - source.getBoundingClientRect().top : 8;
      let label: HTMLElement | null = null;
      let slot: HTMLElement | null = null;
      let minute: number | null = null;

      const move = (m: PointerEvent) => {
        if (!label) {
          if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < START_PX) return;
          label = document.createElement('div');
          label.className = 'px-dy-ghost';
          label.textContent = held.title;
          const small = document.createElement('small');
          small.textContent = shortMinutes(held.minutes);
          label.append(small);
          document.body.append(label);
          slot = document.createElement('div');
          slot.className = 'px-dy-slot';
          source.dataset.lifted = '';
          document.documentElement.classList.add('px-tl-dragging');
          window.getSelection()?.removeAllRanges();
        }
        const el = box.current;
        const r = el?.getBoundingClientRect();
        const { range, at, timeText } = hours.current;
        const on = r !== undefined && m.clientX > r.left - REACH.x && m.clientX < r.right + REACH.x && m.clientY > r.top - REACH.y && m.clientY < r.bottom + REACH.y;
        minute = null;
        if (on && el && slot) {
          const k = r.height / (range.to - range.from);
          minute = snapDrop(range.from + (m.clientY - grip - r.top) / k, at, range);
          slot.style.top = `${(minute - range.from) * k}px`;
          slot.style.height = `${Math.max(20, held.minutes * k - 2)}px`;
          slot.textContent = `${timeText(minute)}  ${held.title}`;
          if (slot.parentNode !== el) el.append(slot);
        } else slot?.remove();
        label.style.transform = `translate(${m.clientX + 12}px, ${m.clientY + 10}px)`;
        label.style.opacity = on ? '0' : '1';
      };
      const stop = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', esc, true);
        label?.remove();
        slot?.remove();
        delete source.dataset.lifted;
        document.documentElement.classList.remove('px-tl-dragging');
        abort.current = null;
      };
      const end = (keep: boolean, still = false) => {
        const was = label !== null;
        const to = minute;
        stop();
        if (!was) return;
        ignoreReleaseClick(still); // it would open the row
        if (!keep) return;
        if (to !== null) drop.current(held.id, to);
        else if (origin === 'hours') drop.current(held.id, null);
      };
      const up = () => end(true);
      const cancel = () => end(false);
      const esc = (k: KeyboardEvent) => {
        if (k.key !== 'Escape' || !label) return;
        k.preventDefault();
        k.stopPropagation();
        end(false, true);
      };
      abort.current = stop;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('keydown', esc, true);
    },
    [box, hours],
  );
}
