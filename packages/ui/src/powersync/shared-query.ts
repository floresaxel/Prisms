/**
 * The provider's reads, through the warm query pool.
 *
 * `@powersync/react`'s `useQuery` opens its watch while rendering and a second one in its
 * effect, and by then the first has usually sent its query: every boot read ran twice.
 */
import { useCallback, useSyncExternalStore } from 'react';

import { useQuery as usePowerSyncQuery } from '@powersync/react';

import type { Row, WarmQueryPool } from './warm-query-pool';

/** Suppress the redundant `isFetching: true -> false` double-render per query. */
const WATCH_OPTS = { reportFetching: false } as const;
const NO_PARAMS: readonly unknown[] = [];
const NOTHING_TO_LEAVE = (): void => undefined;

export interface SharedQuery<T> {
  data?: T[];
  isLoading: boolean;
  isFetching: boolean;
}

/** One watch of `sql` for the whole session, opened once (see warm-query-pool.ts); without a pool (unit tests), the library's own hook. */
export function useQuery<T extends Row = Row>(pool: WarmQueryPool | null, sql: string): SharedQuery<T> {
  const subscribe = useCallback((onChange: () => void) => (pool ? pool.subscribe(sql, sql, NO_PARAMS, onChange) : NOTHING_TO_LEAVE), [pool, sql]);
  const read = useCallback(() => pool!.getSnapshot(sql, sql, NO_PARAMS), [pool, sql]);
  // whether there is a pool never changes while the provider is mounted (the same rule as useRowsRead)
  return (pool ? useSyncExternalStore(subscribe, read, read) : usePowerSyncQuery<T>(sql, [], WATCH_OPTS)) as SharedQuery<T>;
}