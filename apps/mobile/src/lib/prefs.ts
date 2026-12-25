/** Choices kept on this phone only, live wherever they are shown. */
import { useSyncExternalStore } from 'react';

export interface Pref<V> {
  get: () => V;
  set: (v: V) => void;
  use: () => V;
}

function pref<V>(key: string, read: (raw: string | null) => V, write: (v: V) => string): Pref<V> {
  const listeners = new Set<() => void>();
  const get = () => read(localStorage.getItem(key));
  return {
    get,
    set: (v) => {
      localStorage.setItem(key, write(v));
      for (const l of listeners) l();
    },
    use: () =>
      useSyncExternalStore((l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      }, get),
  };
}

export const boolPref = (key: string, fallback: boolean): Pref<boolean> =>
  pref(
    key,
    (raw) => (raw === null ? fallback : raw === '1'),
    (v) => (v ? '1' : '0'),
  );

export const choicePref = <V extends string>(key: string, options: readonly V[], fallback: V): Pref<V> =>
  pref(
    key,
    (raw) => ((options as readonly string[]).includes(raw ?? '') ? (raw as V) : fallback),
    (v) => v,
  );

export const textPref = (key: string): Pref<string> =>
  pref(
    key,
    (raw) => raw ?? '',
    (v) => v,
  );