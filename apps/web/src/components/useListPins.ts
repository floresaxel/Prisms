/**
 * Tasks pinned to the top of a list, remembered per device in localStorage under
 * `key` as `{ [list]: taskId[] }` — a pin belongs to the list it was made in, so
 * one task can be pinned in Overdue and not in All Available. Storage can be
 * missing or throw (private windows, blocked site data): reads fall back to
 * "nothing pinned" and writes to in-memory only, so the screen works either way.
 */
import { useCallback, useState } from 'react';

type Pins = Readonly<Record<string, readonly string[]>>;

function read(key: string): Pins {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw === null ? {} : JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [list, ids] of Object.entries(parsed)) {
      if (Array.isArray(ids)) out[list] = ids.filter((v): v is string => typeof v === 'string');
    }
    return out;
  } catch {
    return {};
  }
}

function write(key: string, pins: Pins): void {
  try {
    const kept = Object.fromEntries(Object.entries(pins).filter(([, ids]) => ids.length > 0));
    if (Object.keys(kept).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(kept));
  } catch {
    /* private mode — in-memory only */
  }
}

export interface ListPins {
  isPinned: (list: string, id: string) => boolean;
  toggle: (list: string, id: string) => void;
}

export function useListPins(key: string): ListPins {
  const [pins, setPins] = useState<Pins>(() => read(key));
  const toggle = useCallback(
    (list: string, id: string) =>
      setPins((prev) => {
        const ids = prev[list] ?? [];
        const next = { ...prev, [list]: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] };
        write(key, next);
        return next;
      }),
    [key],
  );
  const isPinned = useCallback((list: string, id: string) => pins[list]?.includes(id) ?? false, [pins]);
  return { isPinned, toggle };
}
