/**
 * Shared, warm, deduplicated PowerSync watch pool, for the provider's own reads and the screen-local ones.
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
 * emissions when SQLite returns structurally identical rows. When some rows did
 * change, the others keep their identity.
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

/** Shallow equality of two SQLite rows (flat scalar/null columns), without allocating their key lists. */
export const rowEqual = (a: Row, b: Row): boolean => {
  if (a === b) return true;
  let n = 0;
  for (const k in a) {
    if (!Object.is(a[k], b[k])) return false;
    n += 1;
  }
  for (const k in b) if (k !== '') n -= 1;
  return n === 0;
};

/** Fast structural shallow equality for SQLite row arrays (flat scalar/null columns). */
export function rowsEqual(a: readonly Row[] | undefined, b: readonly Row[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!rowEqual(a[i]!, b[i]!)) return false;
  return true;
}

/** `next`, with every row equal to one it had replaced by that one; `prev` itself when nothing changed. */
export function keepRows(prev: Row[], next: Row[]): Row[] {
  let same = prev.length === next.length;
  let byId: Map<unknown, Row> | null = null;
  const out = next.map((r, i) => {
    let p = prev[i];
    if (p === undefined || p['id'] !== r['id']) {
      byId ??= new Map(prev.map((x) => [x['id'], x]));
      p = byId.get(r['id']);
      same = false;
    }
    if (p !== undefined && rowEqual(p, r)) return p;
    same = false;
    return r;
  });
  return same ? prev : out;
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
  readonly sql: string;
  readonly params: readonly unknown[];
  watch: RawWatchedQuery;
  unlisten: () => void;
  readonly listeners: Set<() => void>;
  snapshot: WarmWatchState;
  idleTimer: ReturnType<typeof setTimeout> | null;
  lastUsed: number;
}

export class WarmQueryPool {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;
  private leaving: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly db: WarmPoolDb,
    private readonly graceMs: number = DEFAULT_GRACE_MS,
  ) {}

  private ensureEntry(key: string, sql: string, params: readonly unknown[]): Entry {
    const existing = this.entries.get(key);
    if (existing) return existing;

    activePools.add(this);
    const entry: Entry = {
      key,
      sql,
      params: [...params],
      listeners: new Set(),
      snapshot: INITIAL_STATE,
      idleTimer: null,
      lastUsed: Date.now(),
      ...this.openWatch(sql, params),
    };
    this.listen(entry);

    this.entries.set(key, entry);
    // Opened by a render that may never commit: without a subscriber it goes like any idle one.
    if (this.graceMs > 0) this.closeWhenIdle(entry);
    this.evictOverflow();
    return entry;
  }

  private openWatch(sql: string, params: readonly unknown[]): Pick<Entry, 'watch' | 'unlisten'> {
    const parameters = [...params];
    const watch = this.db
      .customQuery<Row>({
        compile: () => ({ sql, parameters }),
        execute: () => this.db.getAll<Row>(sql, parameters),
      })
      .watch({ reportFetching: false, throttleMs: 30 });
    return { watch, unlisten: () => {} };
  }

  /** Take the entry's snapshot from its (new) watch, and follow it. */
  private listen(entry: Entry): void {
    const raw = entry.watch.state;
    entry.snapshot = raw ? { data: raw.isLoading ? EMPTY_DATA : raw.data, isLoading: raw.isLoading, isFetching: false } : INITIAL_STATE;
    entry.unlisten = entry.watch.registerListener({
      onStateChange: (next) => {
        if (this.disposed) return;
        const prev = entry.snapshot;
        // Suppress identical emissions so unchanged SQLite rows trigger zero React re-renders.
        const data = next.isLoading ? EMPTY_DATA : keepRows(prev.data, next.data);
        if (prev.isLoading === next.isLoading && data === prev.data) return;
        entry.snapshot = { data, isLoading: next.isLoading, isFetching: false };
        for (const cb of entry.listeners) cb();
      },
    });
  }

  private closeWhenIdle(entry: Entry): void {
    if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      if (entry.listeners.size === 0) this.closeEntry(entry);
    }, this.graceMs);
  }

  private closeEntry(entry: Entry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    this.entries.delete(entry.key);
    this.closeWatch(entry);
  }

  private closeWatch(entry: Entry): void {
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
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    entry.lastUsed = Date.now();
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      entry.lastUsed = Date.now();
      // (an entry closed under its subscriber has nothing left to keep warm)
      if (entry.listeners.size === 0 && !this.disposed && this.entries.get(key) === entry) {
        if (this.graceMs <= 0) {
          this.closeEntry(entry);
        } else {
          this.closeWhenIdle(entry);
          this.evictOverflow();
        }
      }
    };
  }

  /**
   * Close every watch and forget its rows without marking the pool permanently
   * disposed. A read still on screen starts over with a watch of its own: closed
   * and left at that, its component would never hear of another row.
   */
  reset(): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.listeners.size === 0 || this.disposed) {
        this.closeEntry(entry);
        continue;
      }
      this.closeWatch(entry);
      Object.assign(entry, this.openWatch(entry.sql, entry.params));
      this.listen(entry);
      for (const cb of entry.listeners) cb();
    }
  }

  /** Mounted (again): a `release` still waiting is called off. */
  keep(): void {
    if (this.leaving !== null) clearTimeout(this.leaving);
    this.leaving = null;
  }

  /** Unmounted: closed on the next turn, unless it is kept again (StrictMode unmounts once for practice). */
  release(): void {
    this.leaving ??= setTimeout(() => this.dispose(), 0);
  }

  /** Close every watch and cancel timers (sign-out / account switch / provider unmount). */
  dispose(): void {
    this.keep();
    this.disposed = true;
    activePools.delete(this);
    this.reset();
  }
}
