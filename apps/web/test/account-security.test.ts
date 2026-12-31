// @vitest-environment jsdom
/** Settings › Account and the second step of signing in, against a stand-in for the server's answers. */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceName, startTwoStep } from '../src/account-security';
import { AccountSecurity } from '../src/components/AccountSecurity';
import { Login } from '../src/screens/Login';
import { installMemoryStorage } from './util/memory-storage';

type Asked = { path: string; body: unknown };
const asked: Asked[] = [];
let answers: Record<string, (body: Record<string, string>) => Response>;
const no = (status: number, code: string) => () => Response.json({ code, message: code }, { status });

const server = { twoStep: false, sessions: [] as object[] };
const row = (id: string, userAgent: string, day: number) => ({ id, token: `token-${id}`, userAgent, createdAt: `2026-12-0${day}T10:00:00Z`, updatedAt: `2026-12-1${day}T10:00:00Z` });

beforeEach(() => {
  installMemoryStorage();
  asked.length = 0;
  server.twoStep = false;
  server.sessions = [row('phone', 'okhttp/4.12.0', 3), row('here', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36', 1), row('old', 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0', 2)];
  answers = {
    'get-session': () => Response.json({ session: { id: 'here' }, user: { id: 'u', email: 'a@b.c', name: 'A', twoFactorEnabled: server.twoStep } }),
    'list-sessions': () => Response.json(server.sessions),
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = url.replace(/^.*\/api\/auth\//, '');
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, string>) : {};
    if (init?.method === 'POST') asked.push({ path, body });
    return (answers[path] ?? (() => new Response('{}', { status: 404 })))(body);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const open = async () => {
  render(createElement(AccountSecurity));
  await screen.findByTestId('account-devices');
};

describe('the devices signed in', () => {
  it('are named, this one first and then the one used last', async () => {
    await open();
    expect(screen.getAllByTestId('account-device').map((d) => d.querySelector('b')!.textContent)).toEqual(['Chrome on Windows', 'Prisms on Android', 'Firefox on Linux']);
    expect(screen.getAllByTestId('account-device')[0]!.textContent).toContain('This device');
  });

  it('can be signed out, one or all of the others', async () => {
    answers['revoke-session'] = () => ((server.sessions = server.sessions.slice(1)), Response.json({ status: true }));
    await open();
    expect(screen.queryByLabelText('Sign out Chrome on Windows')).toBeNull();
    fireEvent.click(screen.getByLabelText('Sign out Prisms on Android'));
    await waitFor(() => expect(screen.getAllByTestId('account-device')).toHaveLength(2));
    expect(asked).toEqual([{ path: 'revoke-session', body: { token: 'token-phone' } }]);
    expect(screen.queryByTestId('devices-sign-out-others')).toBeNull(); // one other: its own button does it
  });

  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36 Edg/140.0', 'Edge on Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15', 'Safari on Mac'],
    ['Prisms/1 CFNetwork/1568.300.101 Darwin/24.2.0', 'Prisms on iPhone'],
    ['curl/8.0', 'Unknown device'],
    [null, 'Unknown device'],
  ])('%s', (ua, name) => expect(deviceName(ua)).toBe(name));

  it('says so when the server cannot be asked, and asks again', async () => {
    const back = answers['list-sessions']!;
    answers['list-sessions'] = () => {
      throw new TypeError('offline');
    };
    render(createElement(AccountSecurity));
    expect((await screen.findByTestId('account-error')).textContent).toContain('could not be reached');
    answers['list-sessions'] = back;
    fireEvent.click(screen.getByText('Try again'));
    await screen.findByTestId('account-devices');
  });
});

describe('the password', () => {
  it('is changed with the current one, and what was typed is not kept on screen', async () => {
    answers['change-password'] = () => Response.json({ token: 't' });
    await open();
    type('password-current', 'the old one');
    type('password-new', 'a better one, longer');
    press('password-change');
    await screen.findByTestId('password-done');
    expect(asked[0]).toEqual({ path: 'change-password', body: { currentPassword: 'the old one', newPassword: 'a better one, longer' } });
    expect((screen.getByTestId('password-current') as HTMLInputElement).value).toBe('');
  });

  it('stays as it is when the current one is wrong', async () => {
    answers['change-password'] = no(400, 'INVALID_PASSWORD');
    await open();
    type('password-current', 'wrong');
    type('password-new', 'a better one, longer');
    press('password-change');
    expect((await screen.findByTestId('account-error')).textContent).toBe('That is not your password.');
    expect(screen.queryByTestId('password-done')).toBeNull();
  });
});

describe('two-step sign-in', () => {
  const SECRET = 'JBSWY3DPEHPK3PXP';
  it('is on only after a code from the app, and then shows the backup codes', async () => {
    answers['two-factor/enable'] = () => Response.json({ totpURI: `otpauth://totp/Prisms:a%40b.c?secret=${SECRET}&issuer=Prisms&digits=6&period=30`, backupCodes: ['aaaaa-11111', 'bbbbb-22222'] });
    answers['two-factor/verify-totp'] = no(401, 'INVALID_CODE');
    await open();
    expect(screen.getByTestId('two-step-state').textContent).toMatch(/^Off/);
    press('two-step-start');
    type('two-step-password', 'the password');
    press('two-step-go');
    expect((await screen.findByTestId('two-step-key')).textContent).toBe('JBSW Y3DP EHPK 3PXP');
    expect(screen.getByRole('img', { name: /QR code/ }).querySelector('path')!.getAttribute('d')).toMatch(/^M0 0/);
    expect(screen.getByText('Open it in an app on this device').getAttribute('href')).toBe(`otpauth://totp/Prisms:a@b.c?secret=${SECRET}&issuer=Prisms`);
    expect(screen.queryByTestId('backup-codes')).toBeNull();

    type('two-step-code', '000 000');
    press('two-step-confirm');
    expect((await screen.findByTestId('account-error')).textContent).toContain('not right');

    answers['two-factor/verify-totp'] = () => ((server.twoStep = true), Response.json({ token: 't', user: {} }));
    type('two-step-code', '123 456');
    press('two-step-confirm');
    expect((await screen.findByTestId('backup-codes')).textContent).toContain('aaaaa-11111');
    expect(asked.at(-1)).toEqual({ path: 'two-factor/verify-totp', body: { code: '123456' } });
    press('backup-codes-done');
    await waitFor(() => expect(screen.getByTestId('two-step-state').textContent).toMatch(/^On/));
  });

  it.each([10, 40, 60, 250])('has a QR code for an email address of %i characters too', async (length) => {
    const email = `${'n'.repeat(length - 6)}@b.com`;
    const secret = 'JBSWY3DPEHPK3PXP'.repeat(4).slice(0, 52); // as long as the real ones
    answers['two-factor/enable'] = () => Response.json({ totpURI: `otpauth://totp/Prisms:${encodeURIComponent(email)}?secret=${secret}&issuer=Prisms&digits=6&period=30`, backupCodes: [] });
    const { link, qr } = await startTwoStep('the password');
    expect(link).toContain(email);
    expect(qr.length).toBeGreaterThanOrEqual(21);
  });

  it('takes the password to turn off', async () => {
    server.twoStep = true;
    answers['two-factor/disable'] = () => ((server.twoStep = false), Response.json({ status: true }));
    await open();
    press('two-step-stop');
    expect((screen.getByTestId('two-step-go') as HTMLButtonElement).disabled).toBe(true);
    type('two-step-password', 'the password');
    press('two-step-go');
    await waitFor(() => expect(screen.getByTestId('two-step-state').textContent).toMatch(/^Off/));
    expect(asked).toEqual([{ path: 'two-factor/disable', body: { password: 'the password' } }]);
  });
});

describe('signing in to such an account', () => {
  const user = { id: 'u', email: 'a@b.c', name: 'A' };
  const start = async () => {
    const onAuthed = vi.fn();
    answers['sign-in/email'] = () => Response.json({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    render(createElement(Login, { onAuthed }));
    type('email', 'a@b.c');
    type('password', 'the password');
    press('submit');
    await screen.findByTestId('auth-code');
    return onAuthed;
  };

  it('takes the code after the password, and nobody is signed in before it', async () => {
    const onAuthed = await start();
    expect(onAuthed).not.toHaveBeenCalled();
    answers['two-factor/verify-totp'] = no(401, 'INVALID_CODE');
    type('auth-code', '111111');
    press('submit');
    expect((await screen.findByTestId('auth-error')).textContent).toContain('not right');
    answers['two-factor/verify-totp'] = () => Response.json({ token: 't', user });
    type('auth-code', '123456');
    press('submit');
    await waitFor(() => expect(onAuthed).toHaveBeenCalledWith(user));
  });

  it('goes back to the password once the server has given up on this try', async () => {
    const onAuthed = await start();
    answers['two-factor/verify-backup-code'] = no(401, 'INVALID_TWO_FACTOR_COOKIE');
    type('auth-code', 'aaaaa-11111');
    press('submit');
    await screen.findByTestId('password');
    expect(screen.getByTestId('auth-error').textContent).toContain('Sign in again');
    expect(onAuthed).not.toHaveBeenCalled();
  });
});
