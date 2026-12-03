/**
 * Keeping a list of done rows on the page a moment after it empties. Reopening
 * the LAST done row would otherwise take its whole section (heading and list)
 * away at once, and with it the list the row leaves from — so the row's check
 * couldn't drain and close (row-exit.ts), and only the fallback sound played.
 */
import { useEffect, useRef, useState } from 'react';

import { REOPEN_HOLD_MS, ROW_EXIT_MS } from './row-exit';

/** Long enough for a reopened row's check to drain and the row to close. */
export const LINGER_MS = REOPEN_HOLD_MS + ROW_EXIT_MS + 60;

/** True while `active`, and for `ms` after it turns false. */
export function useLinger(active: boolean, ms = LINGER_MS): boolean {
  const [held, setHeld] = useState(active);
  useEffect(() => {
    if (active) {
      setHeld(true);
      return;
    }
    const t = setTimeout(() => setHeld(false), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return active || held;
}

/**
 * Groups (by `key`), each kept a moment after it has gone, in its old place with
 * no items: a day of Tasks › Completed whose last row was reopened.
 */
export function useLingerGroups<G extends { items: unknown[] }>(groups: G[], key: (g: G) => string, empty: (k: string) => G, ms = LINGER_MS): G[] {
  const last = useRef<string[]>([]);
  const [gone, setGone] = useState<Map<string, number>>(() => new Map());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const keys = groups.map(key);
  const sig = keys.join('\u0000');
  useEffect(() => {
    const prev = last.current;
    last.current = sig === '' ? [] : sig.split('\u0000');
    const vanished = prev.filter((k) => !last.current.includes(k));
    if (vanished.length === 0) return;
    setGone((m) => {
      const next = new Map(m);
      for (const k of vanished) next.set(k, prev.indexOf(k));
      return next;
    });
    // (not cancelled by the next change: each vanished group gets its own moment)
    const t = setTimeout(() => {
      timers.current.delete(t);
      setGone((m) => {
        const next = new Map(m);
        for (const k of vanished) next.delete(k);
        return next;
      });
    }, ms);
    timers.current.add(t);
  }, [sig, ms]);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach(clearTimeout);
  }, []);
  // a group that has only just gone (the effect above hasn't run yet) is kept in this
  // very render: a render without it would unmount its list before the row could leave
  const held = new Map(gone);
  last.current.forEach((k, at) => {
    if (!keys.includes(k) && !held.has(k)) held.set(k, at);
  });
  if (held.size === 0) return groups;
  const out = [...groups];
  for (const [k, at] of [...held].sort((a, b) => a[1] - b[1])) {
    if (keys.includes(k)) continue;
    out.splice(Math.min(at, out.length), 0, empty(k));
  }
  return out;
}
