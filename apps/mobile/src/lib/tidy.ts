/**
 * The app has two JavaScript engines: its own, and a small one that runs the
 * animations. Each clears up only once its own memory is full. What they still
 * hold of a closed screen is a few bytes to them, but about a megabyte of
 * layout outside them: open and close a hundred tasks and the app would have
 * grown by as many megabytes.
 *
 * The small one hardly ever fills up, so it is told to clear up when nothing
 * moves, a moment after the last thing opened or closed (a few milliseconds).
 * The large one does so by itself while the app is used. Once the app is put
 * away both clear up: the less it holds then, the longer Android keeps it, and
 * the sooner it is back.
 */
import { AppState } from 'react-native';
import { runOnUI } from 'react-native-reanimated';

/** Longer than any way in or out. */
const QUIET_MS = 1500;

interface Engine {
  gc?: () => void;
}

const clearUpAnimations = (): void => {
  runOnUI(() => {
    'worklet';
    (globalThis as Engine).gc?.();
  })();
};

const clearUpAll = (): void => {
  // first its own: some of what the animations hold is held for it
  (globalThis as Engine).gc?.();
  clearUpAnimations();
};

let waiting: ReturnType<typeof setTimeout> | undefined;

/** Something opened or closed: clear up once it has been quiet for a moment. */
export function tidySoon(): void {
  clearTimeout(waiting);
  waiting = setTimeout(clearUpAnimations, QUIET_MS);
}

/** Clear up whenever the app is put away; at once, for an app in the background gets no timers. */
export function tidyWhenAway(): () => void {
  const sub = AppState.addEventListener('change', (state) => {
    if (state === 'background') clearUpAll();
  });
  return () => sub.remove();
}
