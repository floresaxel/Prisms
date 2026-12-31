/** Signing in with a code after the password: what the web and the phone make of the server's answers. */
import { describe, expect, it } from 'vitest';

import { codeRequest, codeTrouble, readSignIn } from '../src/model/two-step';

describe('the answer to a password', () => {
  it('is a person, a question for the code, or nothing this app knows', () => {
    const user = { id: 'u', email: 'a@b.c', name: 'A' };
    expect(readSignIn({ token: 't', user: { ...user, twoFactorEnabled: false } })).toEqual({ kind: 'user', user });
    expect(readSignIn({ twoFactorRedirect: true, twoFactorMethods: ['totp'] })).toEqual({ kind: 'code' });
    for (const other of [null, {}, { user: null }, { twoFactorRedirect: 'yes' }]) expect(readSignIn(other)).toBeNull();
  });
});

describe('a typed code', () => {
  it('goes to the app’s codes when it is six digits, however it was spaced', () => {
    for (const typed of ['123456', '123 456', ' 123456 ']) expect(codeRequest(typed)).toEqual({ path: '/api/auth/two-factor/verify-totp', body: { code: '123456' } });
  });
  it('and is a backup code otherwise', () => {
    expect(codeRequest(' aB3dE-Fg5hI ')).toEqual({ path: '/api/auth/two-factor/verify-backup-code', body: { code: 'aB3dE-Fg5hI' } });
  });
  it('that is turned down says why, and whether to start over', () => {
    expect(codeTrouble(401, { code: 'INVALID_CODE' })).toMatchObject({ over: false });
    expect(codeTrouble(401, { code: 'INVALID_TWO_FACTOR_COOKIE' })).toMatchObject({ over: true });
    expect(codeTrouble(400, { code: 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE' })).toMatchObject({ over: true });
    expect(codeTrouble(429, { code: 'ACCOUNT_TEMPORARILY_LOCKED' })).toMatchObject({ over: true, text: expect.stringContaining('15 minutes') as string });
    expect(codeTrouble(429, { error: 'E_RATE_LIMITED' })).toMatchObject({ over: false, text: expect.stringContaining('minute') as string });
    expect(codeTrouble(502, null).text).toContain('502');
  });
});
