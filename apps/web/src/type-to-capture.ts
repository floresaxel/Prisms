/**
 * Type to capture: on a screen with a capture bar (Tasks), typing goes into it
 * wherever you are — no need to click it first. The bar has focus when the
 * screen opens, and a key typed while nothing that takes text has focus (you
 * clicked a row, a tab, the page) moves focus to the bar, and the key lands there.
 *
 * Left alone: a key typed in another field (a task title being renamed, a picker's
 * search, a details card's fields), with Ctrl / Cmd / Alt (shortcuts), keys that
 * type nothing (arrows, Tab, Escape, Enter…), Space on a button or a menu (it
 * presses it), and anything while a dialog is open.
 *
 * The Agenda's note takes stray typing by the same rules (`useStrayTyping`, in
 * RichJournalEditor), without the focus on open.
 */
import { type RefObject, useEffect, useRef } from 'react';

/** Whether `el` takes typing of its own: a text field, a select, an editable region, or a menu / list that reads keys. */
export function takesTyping(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    // a checkbox, radio, button, range… types nothing
    return ['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week', ''].includes(el.type);
  }
  return el.closest('[role="textbox"], [role="combobox"], [role="searchbox"], [role="menu"], [role="listbox"], [role="grid"], [contenteditable="true"]') !== null;
}

/** Whether an arrow key pressed on `target` is for something else than the screen: a field, a list, or anything open over it. */
export const keysTaken = (target: EventTarget | null): boolean =>
  (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="listbox"], [role="menu"]') !== null)) ||
  document.querySelector('.px-scrim, .px-apop, .px-menu-pop, [aria-modal="true"]') !== null;

/** Whether keydown `e` should go to the capture bar (see the file comment). */
export function routesToCapture(e: KeyboardEvent, doc: Document = document): boolean {
  if (e.defaultPrevented || e.isComposing) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  // one printable character ("a", "É", "?", " "), not "Enter", "ArrowUp", "Dead"…
  if ([...e.key].length !== 1) return false;
  const active = doc.activeElement;
  if (takesTyping(active)) return false;
  if (e.key === ' ' && active instanceof HTMLElement && active !== doc.body && active.closest('button, a, summary, [role="button"], [role="tab"], [role="checkbox"], [role="switch"], [tabindex]')) return false;
  if (doc.querySelector('[aria-modal="true"]')) return false;
  return true;
}

/** Focus the field without scrolling the page to it, the caret after what is typed already. */
function focusAtEnd(input: HTMLInputElement): void {
  input.focus({ preventScroll: true });
  const end = input.value.length;
  try {
    input.setSelectionRange(end, end);
  } catch {
    // (an input type without a caret)
  }
}

/**
 * Call `take` with each keydown that no field is taking (see the file comment).
 * It runs before the key is typed, so whatever `take` focuses is what the browser
 * types it into — the focus has to move right then, not a frame later.
 */
export function useStrayTyping(take: (e: KeyboardEvent) => void): void {
  const latest = useRef(take);
  useEffect(() => {
    latest.current = take;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (routesToCapture(e)) latest.current(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Make `input` the screen's capture bar: focused on open, and where stray typing goes. */
export function useTypeToCapture(input: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const el = input.current;
    // (not on a touch screen, where focusing it would throw up the keyboard)
    const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (el && !touch && !takesTyping(document.activeElement) && !document.querySelector('[aria-modal="true"]')) focusAtEnd(el);
  }, [input]);
  useStrayTyping(() => {
    const field = input.current;
    if (field?.isConnected) focusAtEnd(field);
  });
}
