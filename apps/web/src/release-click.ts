/**
 * Letting go of the mouse at the end of a drag also fires a click, on whatever the press
 * and the release have in common: often the row the drag began in, which would open.
 * Call this as a drag ends and that one click goes nowhere.
 *
 * `held`: the button is still down (Escape ended the drag), so this waits for the
 * release, however late it comes. A new press means that click is not coming any more.
 */
const CLICK_MS = 60; // the click follows its release at once

export function ignoreReleaseClick(held: boolean): void {
  const swallow = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const done = () => {
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('pointerdown', done, true);
  };
  const released = () => {
    window.setTimeout(done, CLICK_MS);
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  window.addEventListener('pointerdown', done, true);
  if (held) window.addEventListener('pointerup', released, true);
  else released();
}
