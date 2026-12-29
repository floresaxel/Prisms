/** A database the warm query pool can watch, whose rows a test sets by table. */
import type { Row, WarmPoolDb } from '../src/powersync/warm-query-pool';

interface State {
  data: Row[];
  isLoading: boolean;
  isFetching: boolean;
}
export interface Watch {
  sql: string;
  params: readonly unknown[];
  closed: boolean;
}

export function poolDb(rowsOf: (sql: string, params: readonly unknown[]) => Row[] = () => []) {
  const watches: (Watch & { emit(next: State): void })[] = [];
  const db: WarmPoolDb = {
    getAll: async <T,>() => [] as T[],
    customQuery(query) {
      const { sql, parameters } = query.compile();
      return {
        watch() {
          const listeners = new Set<(s: State) => void>();
          let state: State = { data: [], isLoading: true, isFetching: false };
          const watch = {
            sql,
            params: parameters,
            closed: false,
            emit(next: State) {
              state = next;
              for (const l of [...listeners]) l(next);
            },
          };
          watches.push(watch);
          return {
            get state() {
              return state;
            },
            registerListener({ onStateChange }: { onStateChange?: (s: State) => void }) {
              if (onStateChange) listeners.add(onStateChange);
              return () => {
                if (onStateChange) listeners.delete(onStateChange);
              };
            },
            close() {
              watch.closed = true;
              listeners.clear();
            },
          };
        },
      };
    },
  };
  return {
    db,
    watches,
    open: () => watches.filter((w) => !w.closed),
    /** Every open watch (of a table, or all of them) reads again, as new row objects. */
    read(table?: string) {
      for (const w of watches) if (!w.closed && (table === undefined || new RegExp(`\\bFROM ${table}\\b`).test(w.sql))) w.emit({ data: rowsOf(w.sql, w.params).map((r) => ({ ...r })), isLoading: false, isFetching: false });
    },
  };
}