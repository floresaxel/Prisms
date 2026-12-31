import { describe, expect, it } from 'vitest';

import {
  computeCanonicalKey,
  isDisposableEmail,
  normalizeEmail,
} from '../src/api/email-normalize.js';

describe('email normalization and canonical deduplication', () => {
  it('trims and lowercases emails', () => {
    expect(normalizeEmail('  Alice.Smith+Promo@GMAIL.com ')).toBe(
      'alice.smith+promo@gmail.com',
    );
  });

  it('strips dots and +tags for gmail and googlemail domains', () => {
    expect(computeCanonicalKey('a.l.i.c.e+1@gmail.com')).toBe('alice@gmail.com');
    expect(computeCanonicalKey('Alice.Smith+test@googlemail.com')).toBe('alicesmith@gmail.com');
  });

  it('strips +tags while preserving dots for other supported providers', () => {
    expect(computeCanonicalKey('first.last+waitlist@proton.me')).toBe('first.last@proton.me');
    expect(computeCanonicalKey('first.last+vip@icloud.com')).toBe('first.last@icloud.com');
    expect(computeCanonicalKey('first.last+tag@outlook.com')).toBe('first.last@outlook.com');
  });

  it('leaves custom corporate domains intact', () => {
    expect(computeCanonicalKey('alex.dev+1@example.org')).toBe('alex.dev+1@example.org');
  });

  it('flags known disposable domains and subdomains', () => {
    expect(isDisposableEmail('user@mailinator.com')).toBe(true);
    expect(isDisposableEmail('user@sub.yopmail.com')).toBe(true);
    expect(isDisposableEmail('user@guerrillamail.com')).toBe(true);
    expect(isDisposableEmail('user@gmail.com')).toBe(false);
    expect(isDisposableEmail('user@acme.co')).toBe(false);
  });
});
