/**
 * What the pointer carries on My Day: a task or a stop onto the hours, a block to another
 * time or another length, and a new stretch drawn on the free hours.
 *
 * Over the hours a slot shows where it would land, on five minutes; over focus time, that it
 * would join it; over Next, that it takes the first gap with room. Anywhere else a small
 * label follows the pointer, and a block let go there is off the day. Carried over the
 * folded agenda, that opens. Near the ends of the hours they scroll by themselves. Escape
 * puts everything back.
 *
 * The mouse and the pen only: on a touch screen the same press scrolls the page. There a
 * press opens the card, which has the time to change.
 *
 * What is carried is kept in a small store, so only the hours and Next are drawn again as
 * it moves.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';

import { MAX_FOCUS_TASKS } from '../focus-session';
import { draftAt, landAt, moveTo, sizeTo, snapTo, takesOf, type DayStop } from '../myday-door';
import type { DayTask, Span } from '../myday-page';
import { ignoreReleaseClick } from '../release-click';
import { shortMinutes } from '../tasks-page';
import { short, type DayActions } from './useDayActions';

const START_PX = 6;
/** How far past the hours' box still counts as over them. */
const REACH = 6;
/** Nearer than this to an end of the hours and they scroll. */
const EDGE_PX = 40;
/** What keeps its own press inside a row; its title does not (`data-row-title`), a row is taken by it. */
const CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [data-no-drag]';

export interface Carried extends Span {
  /** `slot`: where a row would land. The others are a block being changed, or a stretch being drawn. */
  mode: 'slot' | 'move' | 'size' | 'draft';
  /** The block being changed. */
  id: string | null;
  title: string;
}
export interface DragState {
  carried: Carried | null;
  /** The focus session it would join. */
  into: string | null;
  /** It would take the first gap with room. */
  next: boolean;
}
const NOTHING: DragState = { carried: null, into: null, next: false };

/** What the drag needs to know of the page, read as the pointer moves. */
export interface DragWorld {
  hours: Span;
  at: number;
  stops: readonly DayStop[];
  /** The agenda is folded: there are no hours to drop on yet. */
  folded: boolean;
  unfold: () => void;
  /** The hours' scroller, and the full day inside it. */
  scroller: () => HTMLElement | null;
  page: () => HTMLElement | null;
  /** The folded agenda's strip, and the list of stops. */
  strip: () => HTMLElement | null;
  next: () => HTMLElement | null;
  slotFor: (t: DayTask) => number | null;
  act: DayActions;
  say: (message: string) => void;
  open: (stopId: string) => void;
  /** A stretch was drawn, or pressed (`sized` false: it is as long as what goes into it). */
  compose: (span: Span, sized: boolean) => void;
}

const stays = (s: DayStop, now: number): string | null => (s.fixed ? `“${short(s.title)}” is locked on the Agenda` : s.to <= now ? 'That time has passed' : null);

export interface DayDrag {
  subscribe: (cb: () => void) => () => void;
  get: () => DragState;
  /** Carry a row: a task that could be added, or a stop of Next. */
  row: (e: ReactPointerEvent<HTMLElement>, what: DayTask | DayStop) => void;
  block: (e: ReactPointerEvent<HTMLElement>, stop: DayStop, size: boolean) => void;
  draw: (e: ReactPointerEvent<HTMLElement>) => void;
  stop: () => void;
}

const isStop = (what: DayTask | DayStop): what is DayStop => 'held' in what;

function createDrag(world: () => DragWorld): DayDrag {
  let state = NOTHING;
  const listeners = new Set<() => void>();
  const set = (next: DragState) => {
    state = next;
    for (const l of [...listeners]) l();
  };
  let abort: (() => void) | null = null;

  /** The minute the pointer is at. */
  const minuteAt = (y: number): number => {
    const { hours, page } = world();
    const r = page()?.getBoundingClientRect();
    return r && r.height > 0 ? hours.from + ((y - r.top) / r.height) * (hours.to - hours.from) : hours.from;
  };
  const inside = (e: PointerEvent, el: HTMLElement | null, by = 0): boolean => {
    const r = el?.getBoundingClientRect();
    return r !== undefined && e.clientX > r.left - by && e.clientX < r.right + by && e.clientY > r.top - by && e.clientY < r.bottom + by;
  };
  const overHours = (e: PointerEvent): boolean => !world().folded && inside(e, world().scroller(), REACH);

  /** Follow the pointer until it lets go. `move` is called again as the hours scroll under it. */
  const follow = (move: (e: PointerEvent) => void, end: (keep: boolean, still: boolean) => void): void => {
    abort?.();
    let last: PointerEvent | null = null;
    let frame = 0;
    const scroll = () => {
      const el = world().scroller();
      if (last && el && overHours(last)) {
        const r = el.getBoundingClientRect();
        const up = last.clientY - r.top;
        const down = r.bottom - last.clientY;
        const by = up < EDGE_PX ? (up - EDGE_PX) / 5 : down < EDGE_PX ? (EDGE_PX - down) / 5 : 0;
        const was = el.scrollTop;
        if (by !== 0) el.scrollTop += by;
        if (el.scrollTop !== was) move(last);
      }
      frame = requestAnimationFrame(scroll);
    };
    const onMove = (e: PointerEvent) => {
      last = e;
      const w = world();
      if (w.folded && inside(e, w.strip(), 4)) w.unfold();
      move(e);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc, true);
      document.documentElement.classList.remove('px-tl-dragging');
      abort = null;
    };
    const up = () => {
      stop();
      end(true, false);
    };
    const cancel = () => {
      stop();
      end(false, false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      stop();
      end(false, true);
    };
    abort = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc, true);
    frame = requestAnimationFrame(scroll);
  };

  /** The label by the pointer. */
  const ghostOf = () => {
    const el = document.createElement('div');
    el.className = 'px-dy-ghost';
    const small = document.createElement('small');
    return {
      say: (text: string, note = '') => {
        el.textContent = text;
        small.textContent = note;
        if (note) el.append(small);
      },
      at: (e: PointerEvent, shown: boolean) => {
        if (!el.isConnected) document.body.append(el);
        el.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 10}px)`;
        el.style.opacity = shown ? '1' : '0';
      },
      gone: () => el.remove(),
    };
  };

  return {
    subscribe: (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    get: () => state,
    stop: () => abort?.(),

    row: (e, what) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const source = e.currentTarget;
      if (!(e.target instanceof Element) || !source.contains(e.target)) return;
      const control = e.target.closest(CONTROLS);
      if (control && source.contains(control) && !control.hasAttribute('data-row-title')) return;
      const own = isStop(what) ? what : null;
      const t = isStop(what) ? what.task : what;
      if (own?.fixed || (!own && t?.blocked)) return;
      const title = own ? own.title : t!.task.title;
      const minutes = own ? own.to - own.from : takesOf(t!);
      const start = { x: e.clientX, y: e.clientY };
      let ghost: ReturnType<typeof ghostOf> | null = null;
      let minute: number | null = null;
      let into: DayStop | null = null;
      let next = false;
      follow(
        (m) => {
          if (!ghost) {
            if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < START_PX) return;
            ghost = ghostOf();
            source.dataset.lifted = '';
            document.documentElement.classList.add('px-tl-dragging');
            window.getSelection()?.removeAllRanges();
          }
          const w = world();
          const on = overHours(m);
          const here = minuteAt(m.clientY);
          into = (on && t && !own && w.stops.find((s) => s.kind === 'focus' && s.from <= here && s.to > here && s.to > w.at && s.held.length < MAX_FOCUS_TASKS && !s.held.some((x) => x.id === t.id))) || null;
          // held a little below its top, so the slot is under the pointer and not below it
          minute = on && !into ? landAt(here - Math.min(8, minutes / 2), w.at, w.hours) : null;
          next = !on && !own && inside(m, w.next()) && w.slotFor(t!) !== null;
          if (into) ghost.say(`Add to ${into.title}`, `${into.held.length + 1} of ${MAX_FOCUS_TASKS}`);
          else ghost.say(short(title), shortMinutes(minutes));
          ghost.at(m, minute === null);
          set({ carried: minute === null ? null : { mode: 'slot', id: null, title, from: minute, to: Math.min(w.hours.to, minute + minutes) }, into: into?.id ?? null, next });
        },
        (keep, still) => {
          set(NOTHING);
          delete source.dataset.lifted;
          if (!ghost) return;
          ghost.gone();
          ignoreReleaseClick(still); // it would open the row
          if (!keep) return;
          const { act, slotFor } = world();
          if (into && t) return act.join(t, into);
          if (minute !== null) return own ? act.move(own, { from: minute, to: minute + minutes }) : act.add(t!, minute, minutes);
          const slot = next ? slotFor(t!) : null;
          if (slot !== null) act.add(t!, slot);
        },
      );
    },

    block: (e, stop, size) => {
      if (e.button !== 0) return;
      e.preventDefault(); // no text is selected; the focus stays where it is
      if (e.pointerType === 'touch') return world().open(stop.id);
      const start = { x: e.clientX, y: e.clientY };
      const held = minuteAt(e.clientY);
      const ghost = ghostOf();
      ghost.say('Take it off the day');
      let moved = false;
      let to: Span | null = null;
      let out = false;
      follow(
        (m) => {
          if (!moved && Math.hypot(m.clientX - start.x, m.clientY - start.y) < START_PX) return;
          const w = world();
          const why = stays(stop, w.at);
          if (!moved && why) w.say(why);
          moved = true;
          if (why) return;
          document.documentElement.classList.add('px-tl-dragging');
          // (blocked time is not dropped by accident: its card takes it off)
          out = !size && stop.kind !== 'event' && !overHours(m);
          if (out) ghost.at(m, true);
          else ghost.gone();
          const by = minuteAt(m.clientY) - held;
          const length = stop.to - stop.from;
          const from = size ? stop.from : moveTo(stop.from + by, stop.from, w.at, w.hours);
          to = out ? null : { from, to: size ? sizeTo(stop.to + by, stop.from, w.hours) : from + length };
          set({ carried: { mode: size ? 'size' : 'move', id: stop.id, title: stop.title, ...(to ?? { from: stop.from, to: stop.to }) }, into: null, next: false });
        },
        (keep, still) => {
          ghost.gone();
          set(NOTHING);
          if (!moved) return keep ? world().open(stop.id) : undefined;
          ignoreReleaseClick(still);
          if (!keep) return;
          if (out) world().act.off(stop);
          else if (to) world().act.move(stop, to);
        },
      );
    },

    draw: (e) => {
      if (e.button !== 0) return;
      const { at, hours, compose } = world();
      const first = draftAt(minuteAt(e.clientY), at, hours);
      if (!first) return;
      e.preventDefault();
      if (e.pointerType === 'touch') return compose(first, false);
      const start = { x: e.clientX, y: e.clientY };
      let span = first;
      let sized = false;
      const show = () => set({ carried: { mode: 'draft', id: null, title: 'New task', ...span }, into: null, next: false });
      show();
      follow(
        (m) => {
          if (!sized && Math.hypot(m.clientX - start.x, m.clientY - start.y) < START_PX) return;
          sized = true;
          const end = Math.max(first.from + 15, Math.min(world().hours.to, snapTo(minuteAt(m.clientY), 15)));
          span = { from: first.from, to: end };
          show();
        },
        (keep) => {
          // the card's own stretch takes over from the drawn one, in the same place
          if (keep) world().compose(span, sized);
          set(NOTHING);
        },
      );
    },
  };
}

/** One drag for as long as the page is up; it always reads the newest world. */
export function useDayDrag(world: DragWorld): DayDrag {
  const latest = useRef(world);
  latest.current = world;
  const [drag] = useState(() => createDrag(() => latest.current));
  useEffect(() => () => drag.stop(), [drag]);
  return drag;
}

export const useDragState = (drag: DayDrag): DragState => useSyncExternalStore(drag.subscribe, drag.get, drag.get);
/** One part of it, for what is not drawn again with every move. */
export const useDragPart = <T extends string | boolean | null>(drag: DayDrag, part: (s: DragState) => T): T => useSyncExternalStore(drag.subscribe, () => part(drag.get()), () => part(drag.get()));
