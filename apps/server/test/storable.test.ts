/** Text Postgres cannot keep, and errors that would tell a log what somebody wrote (src/storable.ts). */
import { describe, expect, it } from 'vitest';

import { errorSummary, isUnstorable, storable } from '../src/storable';

const HALF = '\ud83d'; // the first half of 😀

describe('storable', () => {
  it('leaves alone what is fine, and does not copy it', () => {
    const value = { title: 'Größe 😀 🇵🇹 👩‍🚀', list: [1, null, true, { deep: ['x'] }], none: undefined };
    expect(storable(value)).toBe(value);
  });
  it('drops NUL and marks half a character, however deep, in names of fields too', () => {
    expect(storable(`a\u0000b${HALF}`)).toBe('ab\ufffd');
    expect(storable({ [`k\u0000${HALF}`]: [{ a: ['\u0000'] }, 'fine'], n: 1 })).toEqual({ 'k\ufffd': [{ a: [''] }, 'fine'], n: 1 });
    expect(storable('\ude00x')).toBe('\ufffdx'); // the other half
  });
  it('mends an emoji cut off by a limit', () => {
    const title = `${'x'.repeat(199)}😀`.slice(0, 200);
    expect(JSON.stringify(storable({ title }))).not.toMatch(/\\ud/i);
  });
  it('does not change what an object is', () => {
    const odd = JSON.parse('{"__proto__":{"a":"\\u0000"}}') as object;
    const clean = storable(odd);
    expect(Object.getPrototypeOf(clean)).toBe(Object.prototype);
    expect(({} as { a?: unknown }).a).toBeUndefined();
  });
});

describe('an error in the log', () => {
  const pg = (code: string, more = {}) => Object.assign(new Error('invalid input syntax for type uuid: "my secret"'), { code, routine: 'string_to_uuid', ...more });
  const failed = (cause: Error) => new Error('Failed query: insert into "journal_entries" ... params: dear diary, my secret', { cause });

  it('names what the database minded, never what was in the query', () => {
    expect(errorSummary(failed(pg('22P02')))).toBe('database error 22P02 string_to_uuid');
    expect(errorSummary(failed(pg('23505', { constraint_name: 'nodes_pkey' })))).toBe('database error 23505 nodes_pkey');
    expect(errorSummary(new Error('wrapped', { cause: failed(pg('22P02')) }))).not.toMatch(/secret|diary/);
    expect(errorSummary(new Error('Failed query: select 1 params: my secret'))).not.toContain('secret');
  });
  it('still says what went wrong, and where, when the code is at fault', () => {
    expect(errorSummary(new TypeError("Cannot read properties of undefined (reading 'x')"))).toMatch(/^TypeError: Cannot read properties of undefined \(reading 'x'\) at .*storable\.test/);
    expect(errorSummary('a string somebody threw')).toBe('Error: string');
    expect(errorSummary(null)).toBe('Error: object');
  });
  it('knows text that cannot be stored', () => {
    expect([pg('22021'), pg('22P05'), pg('22P02'), new Error('x')].map(isUnstorable)).toEqual([true, true, false, false]);
  });
});
