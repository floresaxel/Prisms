import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPersistedStorage } from '../src/boot/local-storage';

const file = (text: string | null = null) => {
  const f = { text, writes: 0, read: () => f.text, write: (t: string) => ((f.text = t), void f.writes++) };
  return f;
};

describe('localStorage on the phone', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reads back at once and is still there after a restart', () => {
    const f = file();
    const s = createPersistedStorage(f);
    s.setItem('a', '1');
    s.setItem('b', '2');
    s.removeItem('a');
    expect([s.getItem('a'), s.getItem('b'), s.length, s.key(0), s.key(1)]).toEqual([null, '2', 1, 'b', null]);
    vi.runAllTimers();
    expect(createPersistedStorage(f).getItem('b')).toBe('2');
  });

  it('saves a burst once, and not when nothing changed', () => {
    const f = file('{"a":"1"}');
    const s = createPersistedStorage(f);
    s.setItem('a', '1');
    s.removeItem('nothing');
    vi.runAllTimers();
    expect(f.writes).toBe(0);
    for (let i = 0; i < 50; i++) s.setItem('n', String(i));
    vi.runAllTimers();
    expect(f.writes).toBe(1);
    expect(JSON.parse(f.text!)).toEqual({ a: '1', n: '49' });
  });

  it('saves at once when the app goes away', () => {
    const f = file();
    const s = createPersistedStorage(f);
    s.setItem('a', '1');
    s.flush();
    expect(JSON.parse(f.text!)).toEqual({ a: '1' });
    s.flush();
    vi.runAllTimers();
    expect(f.writes).toBe(1);
  });

  it('starts empty rather than not at all when the file is damaged', () => {
    for (const text of ['{"a":"1', '[1,2]', 'null', '']) expect(createPersistedStorage(file(text)).length, text).toBe(0);
    expect(createPersistedStorage(file('{"a":1,"b":"2"}')).length).toBe(1);
    const broken = { read: () => { throw new Error('locked'); }, write: () => { throw new Error('full'); } };
    const s = createPersistedStorage(broken);
    s.setItem('a', '1');
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(s.getItem('a')).toBe('1');
  });
});
