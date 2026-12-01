/**
 * A list's title that is also its dropdown: the title reads as a heading with a
 * small chevron, and opens a menu of the other lists it can show — each with its
 * count, the current one ticked. Built for the Agenda's side panel ("To schedule ▾").
 *
 * The menu is portalled to <body> and placed under the title (the panel's list
 * clips whatever overflows it), or over it when the title sits low in the window.
 * It follows the title when the page scrolls or the window resizes, and closes on
 * a pick, Escape, a click elsewhere, or the title leaving the window. Arrow keys
 * move between the choices; Home/End jump.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Ic } from '@prisms/ui';

export interface ListPickerOption<K extends string> {
  key: K;
  label: string;
  count: number;
  /** Drawn before the label (a project's pentagon). */
  icon?: ReactNode;
}

export interface ListPickerGroup<K extends string> {
  /** A small heading over the group ("Projects"); the first group has none. */
  heading?: string;
  options: ListPickerOption<K>[];
}

const POP_W = 260;
/** Room the menu wants under its title before it would rather open upward. */
const ROOM = 280;

export function ListPicker<K extends string>({
  value,
  label,
  groups,
  onChange,
  testId,
}: {
  value: K;
  /** What the title says — the current list's name. */
  label: string;
  groups: ListPickerGroup<K>[];
  onChange: (key: K) => void;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  function pick(key: K) {
    setOpen(false);
    trigger.current?.focus();
    if (key !== value) onChange(key);
  }

  /** Put the menu by the title; false when the title has left the window. */
  const place = (): boolean => {
    if (!trigger.current) return false;
    const r = trigger.current.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return false;
    const width = Math.min(POP_W, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left - 8, window.innerWidth - width - 8));
    // under the title — or over it, when the title sits low in the window (the
    // panel stacked under the calendar) and there is more room above
    const below = window.innerHeight - r.bottom - 18;
    const above = r.top - 18;
    if (below >= ROOM || below >= above) setPos({ left, top: r.bottom + 6, width, maxHeight: Math.max(120, below) });
    else setPos({ left, bottom: window.innerHeight - r.top + 6, width, maxHeight: above });
    return true;
  };
  const placeLatest = useRef(place);
  placeLatest.current = place;

  useLayoutEffect(() => {
    if (open) placeLatest.current();
    else setPos(null);
  }, [open]);

  // opened: focus lands on the current choice, so arrows and Enter work at once
  // (without scrolling anything — the page may still be settling from bringing
  // the title into view)
  const focused = useRef(false);
  useEffect(() => {
    if (!open) {
      focused.current = false;
      return;
    }
    if (!pos || focused.current || !pop.current) return;
    focused.current = true;
    const on = pop.current.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? pop.current.querySelector<HTMLButtonElement>('[role="option"]');
    on?.focus({ preventScroll: true });
    if (on && on.offsetTop + on.offsetHeight > pop.current.clientHeight) pop.current.scrollTop = on.offsetTop - 4;
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as globalThis.Node;
      if (trigger.current?.contains(t) || pop.current?.contains(t)) return;
      setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    // the page scrolled or the window changed: the menu follows its title, and
    // closes only once the title has gone out of the window
    const follow = (e: Event) => {
      if (e.type === 'scroll' && pop.current?.contains(e.target as globalThis.Node)) return; // the menu's own scroll
      if (!placeLatest.current()) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, true);
    };
  }, [open]);

  function onMenuKey(e: KeyboardEvent<HTMLDivElement>) {
    const opts = [...(pop.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];
    const i = opts.indexOf(document.activeElement as HTMLButtonElement);
    const to =
      e.key === 'ArrowDown' ? Math.min(opts.length - 1, i + 1)
      : e.key === 'ArrowUp' ? Math.max(0, i - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? opts.length - 1
      : null;
    if (to === null) return;
    e.preventDefault();
    opts[to]?.focus();
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`px-lpick${open ? ' px-lpick--open' : ''}`}
        data-testid={testId}
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="px-lpick-label">{label}</span>
        <Ic name="chevd" />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={pop}
            className={`px-lpick-pop${pos.bottom !== undefined ? ' px-lpick-pop--up' : ''}`}
            role="listbox"
            aria-label="Show list"
            data-testid={`${testId}-menu`}
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight }}
            onKeyDown={onMenuKey}
          >
            {groups.map((g, gi) =>
              g.options.length === 0 ? null : (
                <div key={g.heading ?? gi} className="px-lpick-group" role="group" aria-label={g.heading}>
                  {gi > 0 && <div className="px-lpick-sep" />}
                  {g.heading && <div className="px-lpick-head">{g.heading}</div>}
                  {g.options.map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      role="option"
                      aria-selected={o.key === value}
                      className={`px-lpick-opt${o.key === value ? ' px-lpick-opt--on' : ''}`}
                      data-testid={`${testId}-opt-${o.key}`}
                      onClick={() => pick(o.key)}
                    >
                      <span className="px-lpick-tick">{o.key === value && <Ic name="check" />}</span>
                      {o.icon}
                      <span className="px-lpick-name">{o.label}</span>
                      <span className="px-lpick-count">{o.count}</span>
                    </button>
                  ))}
                </div>
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
