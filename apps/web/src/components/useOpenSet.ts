/**
 * A set of opened ids (the cards and task groups open on Plan › Roadmap › Flow),
 * remembered per device in localStorage under `key`. The mirror image of
 * useCollapsedSet: everything starts CLOSED and only what was opened is stored,
 * so something new arrives closed. Every change also drops ids that are no longer
 * in `known`, so deleted items don't pile up. Storage can be missing or throw:
 * reads fall back to "nothing open" and writes to in-memory only.
 */
import { useCallback, useMemo, useRef, useState } from 'react';

import { readIds, writeIds } from './useCollapsedSet';

export interface OpenSet {
  readonly ids: ReadonlySet<string>;
  readonly isOpen: (id: string) => boolean;
  readonly toggle: (id: string) => void;
  readonly open: (id: string) => void;
  readonly close: (id: string) => void;
  /** Open exactly these. */
  readonly setAll: (ids: Iterable<string>) => void;
  readonly clear: () => void;
}

export function useOpenSet(key: string, known: readonly string[]): OpenSet {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => readIds(key));
  const knownRef = useRef(known);
  knownRef.current = known;
  const update = useCallback(
    (change: (s: ReadonlySet<string>) => Iterable<string>) =>
      setIds((prev) => {
        const live = new Set(knownRef.current);
        const next = new Set([...change(prev)].filter((id) => live.has(id)));
        if (next.size === prev.size && [...next].every((id) => prev.has(id))) return prev;
        writeIds(key, next);
        return next;
      }),
    [key],
  );
  return useMemo(() => {
    const open = (id: string) => update((s) => [...s, id]);
    const close = (id: string) => update((s) => [...s].filter((x) => x !== id));
    return {
      ids,
      isOpen: (id) => ids.has(id),
      toggle: (id) => update((s) => (s.has(id) ? [...s].filter((x) => x !== id) : [...s, id])),
      open,
      close,
      setAll: (all) => update(() => all),
      clear: () => update(() => []),
    };
  }, [ids, update]);
}
