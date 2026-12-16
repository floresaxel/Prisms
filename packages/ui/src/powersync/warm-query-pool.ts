/**
 * Shared, warm, deduplicated PowerSync watch pool for screen-local reads.
 *
 * `@powersync/react`'s `useQuery` has three costly behaviours on tab switches:
 *   1. It creates a `WatchedQuery` during render (`useState`), then IMMEDIATELY
 *      closes and recreates it in `useEffect` — firing TWO SQLite worker IPC
 *      queries and TWO state updates per hook on every mount.
 *   2. It does not deduplicate identical queries across sibling components (e.g.
 *      multiple screens/components opening separate watches for the same habit
 *      tables or tag tables).
 *   3. It closes every watch the instant a screen unmounts, forcing a full cold
 *      re-subscribe and N worker round-trips on every tab switch.
 *
 * This pool opens ONE `db.customQuery(...).watch({ reportFetching: false })`
 * per `(sql, params)` key, shares it across all mounted callers, keeps it warm
 * across tab switches for a grace window (`GRACE_MS`), and suppresses redundant
 * emissions when SQLite returns structurally identical rows.
 */

export type Row = Record<string, unknown>;

export interface WarmWatchState {
  readonly data: Row[];
  readonly isLoading: boolean;
  readonly isFetching: boolean;
}

interface RawWatchedQuery {
  readonly state: {
    readonly data: Row[];
    readonly isLoading: boolean;
    readonly isFetching: boolean;
  };
  registerListener(listener: {
    onStateChange?: (state: { data: Row[]; isLoading: boolean; isFetching: boolean }) => void;
  }): () => void;
  close(): void;
}

/** Minimal structural slice of `PowerSyncDatabase` needed by `WarmQueryPool`. */
export interface WarmPoolDb {
  getAll<T>(sql: string, parameters?: unknown[]): Promise<T[]>;
  customQuery<RowType>(query: {
    compile(): { sql: string; parameters: readonly unknown[] };
    execute(): Promise<RowType[]>;
  }): {
    watch(options: { reportFetching?: boolean; throttleMs?: number }): RawWatchedQuery;
  };
}

export function isWarmPoolDb(db: unknown): db is WarmPoolDb {
  return (
    db !== null &&
    typeof db === 'object' &&
    typeof (db as { customQuery?: unknown }).customQuery === 'function' &&
    typeof (db as { getAll?: unknown }).getAll === 'function'
  );
}

/** Fast structural shallow equality for SQLite row arrays (flat scalar/null columns). */
export function rowsEqual(a: readonly Row[] | undefined, b: readonly Row[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ra = a[i]!;
    const rb = b[i]!;
    if (ra === rb) continue;
    const keysA = Object.keys(ra);
    const keysB = Object.keys(rb);
    if (keysA.length !== keysB.length) return false;
    for (let k = 0; k < keysA.length; k++) {
      const key = keysA[k]!;
      if (!Object.is(ra[key], rb[key])) return false;
    }
  }
  return true;
}

const EMPTY_DATA: Row[] = [];
const INITIAL_STATE: WarmWatchState = Object.freeze({ data: EMPTY_DATA, isLoading: true, isFetching: false });

/** Keep idle screen-local watches warm across tab switches for 60 s before closing. */
const DEFAULT_GRACE_MS = 60_000;
const MAX_WARM_IDLE = 32;

const activePools = new Set<WarmQueryPool>();

/** Clear all live warm query pools (sign-out / account switch / test reset). */
export function clearAllWarmQueryPools(): void {
  for (const pool of activePools) pool.reset();
}

interface Entry {
  readonly key: string;
  readonly watch: RawWatchedQuery;
  readonly unlisten: () => void;
  readonly listeners: Set<() => void>;
  snapshot: WarmWatchState;
  idleTimer: ReturnType<typeof setTimeout> | null;
  lastUsed: number;
}

export class WarmQueryPool {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(
    private readonly db: WarmPoolDb,
    private readonly graceMs: number = DEFAULT_GRACE_MS,
  ) {
    activePools.add(this);
  }

  private ensureEntry(key: string, sql: string, params: readonly unknown[]): Entry {
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.idleTimer !== null) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      existing.lastUsed = Date.now();
      return existing;
    }

    const parameters = [...params];
    const watch = this.db
      .customQuery<Row>({
        compile: () => ({ sql, parameters }),
        execute: () => this.db.getAll<Row>(sql, parameters),
      })
      .watch({ reportFetching: false, throttleMs: 30 });

    const initialRaw = watch.state;
    const initialSnap: WarmWatchState = initialRaw
      ? {
          data: initialRaw.isLoading ? EMPTY_DATA : initialRaw.data,
          isLoading: initialRaw.isLoading,
          isFetching: false,
        }
      : INITIAL_STATE;

    const entry: Entry = {
      key,
      watch,
      unlisten: () => {},
      listeners: new Set(),
      snapshot: initialSnap,
      idleTimer: null,
      lastUsed: Date.now(),
    };

    const unlisten = watch.registerListener({
      onStateChange: (next) => {
        if (this.disposed) return;
        const prev = entry.snapshot;
        const nextData = next.isLoading ? EMPTY_DATA : next.data;
        // Suppress identical emissions so unchanged SQLite rows trigger zero React re-renders.
        if (prev.isLoading === next.isLoading && rowsEqual(prev.data, nextData)) return;
        entry.snapshot = {
          data: rowsEqual(prev.data, nextData) ? prev.data : nextData,
          isLoading: next.isLoading,
          isFetching: false,
        };
        for (const cb of entry.listeners) cb();
      },
    });
    (entry as { unlisten: () => void }).unlisten = unlisten;

    this.entries.set(key, entry);
    this.evictOverflow();
    return entry;
  }

  private closeEntry(entry: Entry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    this.entries.delete(entry.key);
    try {
      entry.unlisten();
    } catch {
      /* listener already torn down */
    }
    try {
      entry.watch.close();
    } catch {
      /* watch already closed */
    }
  }

  private evictOverflow(): void {
    const idle: Entry[] = [];
    for (const e of this.entries.values()) {
      if (e.listeners.size === 0) idle.push(e);
    }
    if (idle.length <= MAX_WARM_IDLE) return;
    idle.sort((a, b) => a.lastUsed - b.lastUsed);
    for (let i = 0; i < idle.length - MAX_WARM_IDLE; i++) {
      this.closeEntry(idle[i]!);
    }
  }

  /** Current snapshot (synchronous — returns warm live rows on frame 1 when cached). */
  getSnapshot(key: string, sql: string, params: readonly unknown[]): WarmWatchState {
    if (this.disposed) return INITIAL_STATE;
    const entry = this.entries.get(key);
    if (entry) return entry.snapshot;
    // Create lazily on first read so the watch starts immediately, once, with no
    // unmount/remount double-fire.
    return this.ensureEntry(key, sql, params).snapshot;
  }

  /** Subscribe for `useSyncExternalStore`; keeps the watch warm after unmount for `graceMs`. */
  subscribe(key: string, sql: string, params: readonly unknown[], listener: () => void): () => void {
    if (this.disposed) return () => {};
    const entry = this.ensureEntry(key, sql, params);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      entry.lastUsed = Date.now();
      if (entry.listeners.size === 0 && !this.disposed) {
        if (this.graceMs <= 0) {
          this.closeEntry(entry);
        } else {
          entry.idleTimer = setTimeout(() => {
            if (entry.listeners.size === 0) this.closeEntry(entry);
          }, this.graceMs);
          this.evictOverflow();
        }
      }
    };
  }

  /** Close every watch and clear cached snapshots without marking the pool permanently disposed. */
  reset(): void {
    for (const entry of [...this.entries.values()]) {
      this.closeEntry(entry);
    }
    this.entries.clear();
  }

  /** Close every watch and cancel timers (sign-out / account switch / provider unmount). */
  dispose(): void {
    this.disposed = true;
    activePools.delete(this);
    this.reset();
  }
}
