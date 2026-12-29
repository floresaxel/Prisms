/**
 * Which database errors make the client try again and which reject a command: the
 * code sits under drizzle's wrapper, and a transient failure taken for a poison
 * command would throw the user's offline write away.
 */
import { describe, expect, it } from 'vitest';

import { errorCode, isRetryableError, isUniqueViolation } from '../src/pg-error';

/** What drizzle throws: its own error, with the driver's as the cause. */
const wrapped = (code: string, message = 'x') => new Error('Failed query', { cause: Object.assign(new Error(message), { code }) });

describe('database error codes', () => {
  it('finds the code on the error itself and under drizzle’s wrapper', () => {
    expect(errorCode(Object.assign(new Error('x'), { code: '40P01' }))).toBe('40P01');
    expect(errorCode(wrapped('23505'))).toBe('23505');
    expect(errorCode(new Error('outer', { cause: wrapped('40001') }))).toBe('40001');
    expect(isUniqueViolation(wrapped('23505'))).toBe(true);
    expect(isUniqueViolation(wrapped('23514'))).toBe(false);
  });

  it('has none for an error without one, and survives a chain that loops', () => {
    expect(errorCode(new Error('plain'))).toBeUndefined();
    expect(errorCode('a string')).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
    const loop = new Error('loop');
    loop.cause = loop;
    expect(errorCode(loop)).toBeUndefined();
    expect(isRetryableError(loop)).toBe(false);
  });

  it.each(['40001', '40P01', '57P01', '08006', '53300', '26000', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECTION_DESTROYED', 'CONNECT_TIMEOUT', 'ECONNRESET', 'ECONNREFUSED'])(
    '%s is worth trying again',
    (code) => expect(isRetryableError(wrapped(code))).toBe(true),
  );

  it.each(['23505', '23503', '23514', '22P02', '42703', '0A000', 'P0001'])('%s is not', (code) => expect(isRetryableError(wrapped(code))).toBe(false));

  it('a prepared statement gone stale is worth trying again, any other unsupported feature is not', () => {
    expect(isRetryableError(wrapped('0A000', 'cached plan must not change result type'))).toBe(true);
    expect(isRetryableError(wrapped('0A000', 'cannot do that'))).toBe(false);
  });
});
