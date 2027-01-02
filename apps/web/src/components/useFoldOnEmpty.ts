/**
 * Folds an opened task when its own empty space is clicked: My Day (DayCould) and Tasks
 * (TaskLine). Empty is what is left once every control in the card, and a little room
 * around each, is taken out, so a press that just misses a button does nothing.
 */
import { useEffect, useRef, type MouseEvent, type RefObject } from 'react';

/** What is pressed for its own sake: a title that renames, and a day to plan for, among them. */
const CONTROL = 'button, a, input, textarea, select, label, [role="button"], [contenteditable="true"], [data-day]';
/** A menu of the row's, its "Delete?", or a dialog: a press outside one only closes that. */
const MENU_IN_ROW = '[aria-expanded="true"], .px-xpop';
const OVER_PAGE = '[aria-modal="true"], .px-apop, .px-ppick-pop:not(.px-ppick-pop--out), .px-sel-pop, .px-lpick-pop';
/** The room around a control that still belongs to it, in px. */
const NEAR = 8;

interface At {
  target: EventTarget | null;
  clientX: number;
  clientY: number;
}

function onEmptySpace(row: HTMLElement, { target, clientX: x, clientY: y }: At): boolean {
  // (React also hands the row what is pressed in its menus, which are drawn elsewhere on the page)
  if (!(target instanceof Element) || !row.contains(target) || target.closest(CONTROL)) return false;
  return ![...row.querySelectorAll(CONTROL)].some((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false; // not drawn
    return x > r.left - NEAR && x < r.right + NEAR && y > r.top - NEAR && y < r.bottom + NEAR;
  });
}

const menuOpen = (row: HTMLElement): boolean => row.querySelector(MENU_IN_ROW) !== null || document.querySelector(OVER_PAGE) !== null;

/** Some of the row's text has just been selected by dragging over it. */
function textSelected(row: HTMLElement): boolean {
  const s = window.getSelection();
  return s !== null && !s.isCollapsed && s.anchorNode !== null && row.contains(s.anchorNode);
}

/** The row's `onClick`. The press has to begin on empty space too, with no menu open. */
export function useFoldOnEmpty(row: RefObject<HTMLElement | null>, open: boolean, fold: () => void): (e: MouseEvent<HTMLElement>) => void {
  /** Whether the press now ending may fold it; null when there was none (a click made by script). */
  const pressed = useRef<boolean | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    pressed.current = null;
    // on the window, before an open menu hears the press and is gone
    const press = (e: PointerEvent) => {
      pressed.current = row.current !== null && onEmptySpace(row.current, e) && !menuOpen(row.current);
    };
    window.addEventListener('pointerdown', press, true);
    return () => window.removeEventListener('pointerdown', press, true);
  }, [open, row]);
  return (e) => {
    const began = pressed.current;
    pressed.current = null;
    const el = row.current;
    if (!open || el === null || began === false || !onEmptySpace(el, e.nativeEvent) || menuOpen(el) || textSelected(el)) return;
    fold();
  };
}
