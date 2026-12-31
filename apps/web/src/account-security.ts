/**
 * Who can get into this account: its password, the code after it, and the devices signed
 * in (security audit, section 5). All of it is Better Auth's; nothing is kept here.
 */
import { qrMatrix } from '@prisms/ui/model/qr';
import { codeTrouble } from '@prisms/ui/model/two-step';

import { config } from './config';

export interface SignedInDevice {
  id: string;
  /** What ending it takes. */
  token: string;
  /** "Chrome on Windows". */
  name: string;
  current: boolean;
  since: string;
  /** Renewed about once a day while it is used. */
  active: string;
}

export interface AccountState {
  twoStep: boolean;
  /** This one first, then the one used last. */
  devices: SignedInDevice[];
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${config.apiBaseUrl}/api/auth/${path}`, {
    credentials: 'include',
    ...(body !== undefined && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const answer = (await res.json().catch(() => null)) as T | null;
  if (res.ok) return answer as T;
  const said = answer as { code?: string; message?: string } | null;
  if (path === 'two-factor/verify-totp') throw new Error(codeTrouble(res.status, said).text);
  if (res.status === 429) throw new Error('Too many tries. Wait a minute, then try again.');
  if (said?.code === 'INVALID_PASSWORD') throw new Error('That is not your password.');
  if (res.status === 401 || res.status === 403) throw new Error('Your sign-in has ended. Sign in again.');
  throw new Error(said?.message ?? `The server said no (${res.status}).`);
}

/** Which program on what, as far as it says. The phone app asks through Android's or Apple's own client. */
export function deviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  if (/^okhttp\//i.test(ua)) return 'Prisms on Android';
  if (/^Prisms\b.*CFNetwork/i.test(ua)) return 'Prisms on iPhone';
  const on = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux|X11/.test(ua) ? 'Linux' : null;
  const what = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /(Firefox|FxiOS)\//.test(ua) ? 'Firefox' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  if (on === null && what === null) return 'Unknown device';
  return what === null ? on! : on === null ? what : `${what} on ${on}`;
}

export async function readAccount(): Promise<AccountState> {
  type Row = { id: string; token: string; userAgent?: string | null; createdAt: string; updatedAt: string };
  const [own, rows] = await Promise.all([call<{ session: { id: string }; user: { twoFactorEnabled?: boolean | null } } | null>('get-session'), call<Row[]>('list-sessions')]);
  if (own === null) throw new Error('Your sign-in has ended. Sign in again.');
  const devices = rows.map((r) => ({ id: r.id, token: r.token, name: deviceName(r.userAgent), current: r.id === own.session.id, since: r.createdAt, active: r.updatedAt }));
  devices.sort((a, b) => Number(b.current) - Number(a.current) || Date.parse(b.active) - Date.parse(a.active));
  return { twoStep: own.user.twoFactorEnabled === true, devices };
}

/** The server ends every other session with it, whatever is asked here (apps/server/src/auth.ts). */
export const changePassword = (currentPassword: string, newPassword: string): Promise<unknown> => call('change-password', { currentPassword, newPassword });

export const signOutDevice = (token: string): Promise<unknown> => call('revoke-session', { token });
export const signOutOthers = (): Promise<unknown> => call('revoke-other-sessions', {});

export interface TwoStepSetup {
  /** `otpauth://…`, to open the authenticator app on this very device. */
  link: string;
  /** The same as a QR code. */
  qr: boolean[][];
  /** The same secret to type, in fours. */
  key: string;
  backupCodes: string[];
}

/** The first half: it is not on before a code from the app has been given (`confirmTwoStep`). */
export async function startTwoStep(password: string): Promise<TwoStepSetup> {
  const { totpURI, backupCodes } = await call<{ totpURI: string; backupCodes: string[] }>('two-factor/enable', { password });
  const uri = new URL(totpURI);
  const secret = uri.searchParams.get('secret') ?? '';
  // "Prisms:nora@example.com" is only what the app calls it. That it is six digits every
  // thirty seconds is what every app assumes, so that is left out
  const name = decodeURIComponent(uri.pathname.split('/').pop() ?? '');
  const linkFor = (label: string) => `otpauth://totp/${encodeURIComponent(label).replaceAll('%40', '@').replaceAll('%3A', ':')}?secret=${secret}`;
  const link = `${linkFor(name)}&issuer=Prisms`;
  // a long address does not fit in a QR code: then with less of a name, since the key is what counts
  const qr = [link, linkFor(name), linkFor(name.slice(0, 30)), linkFor('Prisms')].map((l) => qrMatrix(l, 'L')).find((m) => m !== null);
  return { link, qr: qr ?? [], key: secret.match(/.{1,4}/g)?.join(' ') ?? '', backupCodes };
}

export const confirmTwoStep = (code: string): Promise<unknown> => call('two-factor/verify-totp', { code: code.replace(/\s/g, '') });
export const stopTwoStep = (password: string): Promise<unknown> => call('two-factor/disable', { password });
export const newBackupCodes = async (password: string): Promise<string[]> => (await call<{ backupCodes: string[] }>('two-factor/generate-backup-codes', { password })).backupCodes;
