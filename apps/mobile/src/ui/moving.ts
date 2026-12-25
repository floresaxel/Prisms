/**
 * Whether the screen stands still. A sheet or a page that was just asked for
 * takes a moment to come up, one that is closed a moment to leave. A second tap
 * in that moment would reach what was there before, or whatever happens to come
 * up under the finger: open the same sheet twice, close it before it was read,
 * finish a task on the page that slides in. So such a tap doesn't count.
 */
const COMING_MS = 400;
export const LEAVING_MS = 300;

// not the time of day: that can be set back
let until = 0;

/** Something comes up, or leaves. */
export function screenMoves(ms = COMING_MS): void {
  until = Math.max(until, performance.now() + ms);
}

export const screenIsMoving = (): boolean => performance.now() < until;
