/**
 * Shared localStorage-backed preference store for per-device web settings.
 *
 * Reads synchronously through `useSyncExternalStore`, broadcasts in-tab writes
 * immediately to all mounted readers, and listens for cross-tab `storage` events.
 */
import { useSyncExternalStore } from 'react';

export interface LocalPrefStore<T extends string> {
  read: () => T;
  set: (value: string) => void;
  use: () => T;
}

export function createLocalPref<T extends string>(
  key: string,
  defaultValue: T,
  isValid: (v: string) => v is T,
): LocalPrefStore<T> {
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const read = (): T => {
    try {
      const stored = localStorage.getItem(key) ?? '';
      return isValid(stored) ? stored : defaultValue;
    } catch {
      return defaultValue; // no storage (private mode, or bare Node global)
    }
  };

  const onStorage = (e: StorageEvent): void => {
    // key === null is a whole-storage clear, which counts as a change.
    if (e.key !== null && e.key !== key) return;
    notify();
  };

  const subscribe = (cb: () => void): (() => void) => {
    listeners.add(cb);
    if (listeners.size === 1 && typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
    }
    return () => {
      listeners.delete(cb);
      if (listeners.size === 0 && typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
      }
    };
  };

  return {
    read,
    set(value: string): void {
      if (!isValid(value)) return;
      try {
        localStorage.setItem(key, value);
      } catch {
        /* best-effort — the in-memory session still honours the choice */
      }
      notify();
    },
    use: (): T => useSyncExternalStore(subscribe, read, () => defaultValue),
  };
}
