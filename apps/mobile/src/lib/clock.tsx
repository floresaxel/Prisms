/**
 * The time, for things on screen: one timer for the whole app per beat, stopped
 * while the app is in the background, and right again the moment it is back.
 */
import { createContext, startTransition, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { asEpochMillis, type Instant } from '@prisms/core';

function createClock(beat: number, read: () => number) {
  let value = read();
  let timer: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<() => void>();
  const tick = () => {
    const next = read();
    if (next === value) return;
    value = next;
    for (const l of listeners) l();
  };
  const start = () => {
    if (timer !== null || listeners.size === 0) return;
    tick();
    timer = setInterval(tick, beat);
  };
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  AppState.addEventListener('change', (state) => (state === 'active' ? start() : stop()));
  return {
    get: () => value,
    subscribe: (l: () => void) => {
      listeners.add(l);
      if (AppState.currentState !== 'background') start();
      return () => {
        listeners.delete(l);
        if (listeners.size === 0) stop();
      };
    },
  };
}

const second = createClock(1000, () => Math.floor(Date.now() / 1000) * 1000);
const minute = createClock(5000, () => Math.floor(Date.now() / 60_000) * 60_000);

/** Now, to the second: a running timer's digits. */
export const useSecond = (): Instant => asEpochMillis(useSyncExternalStore(second.subscribe, second.get));

const MinuteContext = createContext<number | null>(null);

/**
 * Gives the app the time to the minute. Every list reads it, so a new minute draws
 * a great deal again; none of that is urgent, and it is done in time that is left
 * over, never in the way of a finger.
 */
export function MinuteProvider({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(minute.get);
  useEffect(() => {
    const read = () => startTransition(() => setNow(minute.get()));
    const stop = minute.subscribe(read);
    read();
    return stop;
  }, []);
  return <MinuteContext.Provider value={now}>{children}</MinuteContext.Provider>;
}

/** Now, to the minute: everything else that depends on the time. */
export function useMinute(): Instant {
  const now = useContext(MinuteContext);
  if (now === null) throw new Error('useMinute outside MinuteProvider');
  return asEpochMillis(now);
}
