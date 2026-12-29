/**
 * Reading a database error. drizzle wraps what the driver throws and keeps it as
 * `cause`, so the Postgres / socket code sits one level down.
 */

/** The error that carries a code, wherever it sits in the chain of causes. */
function coded(error: unknown): { code: string; message?: unknown } | undefined {
  let e: unknown = error;
  for (let depth = 0; depth < 5 && typeof e === 'object' && e !== null; depth += 1) {
    if (typeof (e as { code?: unknown }).code === 'string') return e as { code: string; message?: unknown };
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The Postgres / socket error code, or undefined for an error that has none. */
export const errorCode = (error: unknown): string | undefined => coded(error)?.code;

export const isUniqueViolation = (error: unknown): boolean => errorCode(error) === '23505';

/**
 * Transient errors that should 500 the upload (so the client retries the whole
 * batch), NOT be converted to a per-command E_INTERNAL rejection (S4-F8): pg
 * connection-exception (08*), serialization failure / deadlock (40001/40P01),
 * admin shutdown (57P01), insufficient resources (53*), node network errors and
 * the driver's own words for a lost connection (CONNECTION_*, CONNECT_TIMEOUT).
 * So is a prepared statement that went stale under a running server (a migration
 * changed a column's type): the driver prepares it again for the next try.
 * Everything else (constraint/data/logic errors) is a poison command.
 */
export function isRetryableError(error: unknown): boolean {
  const found = coded(error);
  if (found === undefined) return false;
  const { code } = found;
  return (
    /^08/.test(code) ||
    /^53/.test(code) ||
    /^CONNECTION_/.test(code) ||
    code === 'CONNECT_TIMEOUT' ||
    code === '40001' ||
    code === '40P01' ||
    code === '57P01' ||
    code === '26000' ||
    (code === '0A000' && String(found.message).includes('cached plan')) ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT'
  );
}
