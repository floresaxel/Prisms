/**
 * The server's Postgres client. drizzle runs every query through `sql.unsafe()`,
 * which it never asks postgres.js to prepare: each one costs two round trips, and is parsed
 * and planned again. Here they are prepared (once per connection, by query text),
 * which is one round trip and lets the queries of one transaction go out together.
 */
import postgres from 'postgres';

/**
 * Queries with more parameters than this stay unprepared: they are the ones whose
 * text varies with a list's length, and each text would stay prepared for as long
 * as the connection lives.
 */
export const MAX_PREPARED_PARAMS = 32;

type Unsafe = (query: string, ...rest: unknown[]) => unknown;
type Open = (...args: unknown[]) => unknown;
/** What a client and the clients its transactions hand out have in common. */
interface Runs {
  unsafe: Unsafe;
  begin?: Open;
  savepoint?: Open;
}

function preparing<T extends Runs>(sql: T): T {
  const unsafe = sql.unsafe;
  sql.unsafe = (query, ...rest) => {
    const [args, options] = rest;
    // no parameters (begin, commit, set transaction): the simple protocol, one trip as it is
    if (!Array.isArray(args) || args.length === 0 || args.length > MAX_PREPARED_PARAMS) return unsafe(query, ...rest);
    // last, so that it wins: since 0.45.4 drizzle names its own default here, `prepare: false`
    return unsafe(query, args, { ...(options as object | undefined), prepare: true });
  };
  // a transaction and a savepoint hand out a client of their own
  for (const name of ['begin', 'savepoint'] as const) {
    const open = sql[name];
    if (typeof open !== 'function') continue;
    sql[name] = (...args) => open(...args.map((a) => (typeof a === 'function' ? (inner: Runs): unknown => (a as Open)(preparing(inner)) : a)));
  }
  return sql;
}

export function createPgClient(url: string, options: postgres.Options<Record<string, postgres.PostgresType>>): postgres.Sql {
  return preparing(postgres(url, options) as unknown as Runs) as unknown as postgres.Sql;
}
