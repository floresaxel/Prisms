/**
 * A letter that is a shortcut on a screen where typing already goes somewhere: the
 * Agenda's P (its plans), where a stray letter starts the day's note
 * (`useStrayTyping`). Pressed on its own it is the shortcut; pressed as part of a
 * word — another letter right before or right after it — it is typing, and lands
 * where the rest of the word does. So the press waits a moment for a next letter.
 */
import { useEffect, useRef } from 'react';

import { routesToCapture, takesTyping } from './type-to-capture';

/** How long the letter waits for another one to follow it. */
export const ALONE_MS = 260;
/** A letter this soon after another is the middle of a word. */
export const TYPING_MS = 600;

const isLetter = (e: KeyboardEvent): boolean => [...e.key].length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;

/** Call `act` when `key` (a lower-case letter) is pressed on its own, with no field taking it. */
export function useLoneKey(key: string, act: () => void): void {
  const latest = useRef(act);
  useEffect(() => {
    latest.current = act;
  });
  useEffect(() => {
    let held: { letter: string; timer: number } | null = null;
    let typedAt = -Infinity;
    let replaying = false;
    const onKey = (e: KeyboardEvent) => {
      if (replaying) return;
      if (held) {
        if (e.repeat || !isLetter(e)) return;
        // a word after all: the letter goes where stray typing goes, and this one follows it
        const { letter, timer } = held;
        held = null;
        window.clearTimeout(timer);
        typedAt = e.timeStamp;
        replaying = true;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: letter, cancelable: true }));
        replaying = false;
        if (takesTyping(document.activeElement)) document.execCommand?.('insertText', false, letter);
        return;
      }
      const inAWord = e.timeStamp - typedAt < TYPING_MS;
      if (isLetter(e)) typedAt = e.timeStamp;
      if (e.repeat || inAWord || e.key.toLowerCase() !== key || !routesToCapture(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      held = {
        letter: e.key,
        timer: window.setTimeout(() => {
          held = null;
          typedAt = -Infinity;
          latest.current();
        }, ALONE_MS),
      };
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (held) window.clearTimeout(held.timer);
    };
  }, [key]);
}
