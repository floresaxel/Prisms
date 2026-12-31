/**
 * Signing in with a password and, for who has turned it on, a code after it: how the
 * server's answers read (Better Auth and its two-factor plugin). The web and the phone
 * make the calls in their own ways and share what they mean.
 */
import type { SessionUser } from './session-boot';

/** Signed in, or the password was right and the code comes next. */
export type SignInAnswer = { kind: 'user'; user: SessionUser } | { kind: 'code' };

export function readSignIn(body: unknown): SignInAnswer | null {
  const b = body as { user?: SessionUser; twoFactorRedirect?: boolean } | null;
  if (b?.twoFactorRedirect === true) return { kind: 'code' };
  return b?.user ? { kind: 'user', user: { id: b.user.id, email: b.user.email, name: b.user.name } } : null;
}

/** Where a typed code goes: six digits are from the authenticator app, anything else is a backup code. */
export function codeRequest(typed: string): { path: string; body: { code: string } } {
  const code = typed.replace(/\s/g, '');
  return /^\d{6}$/.test(code) ? { path: '/api/auth/two-factor/verify-totp', body: { code } } : { path: '/api/auth/two-factor/verify-backup-code', body: { code } };
}

export interface CodeTrouble {
  text: string;
  /** The password has to be given again first. */
  over: boolean;
}

/** Why a code was turned down, in words. */
export function codeTrouble(status: number, body: unknown): CodeTrouble {
  const code = (body as { code?: string } | null)?.code ?? '';
  if (code === 'ACCOUNT_TEMPORARILY_LOCKED') return { text: 'Too many wrong codes. Wait 15 minutes, then sign in again.', over: true };
  if (code === 'INVALID_TWO_FACTOR_COOKIE' || code === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE') return { text: 'That took too long or too many tries. Sign in again.', over: true };
  if (status === 429) return { text: 'Too many tries. Wait a minute, then try again.', over: false };
  if (status === 400 || status === 401) return { text: 'That code is not right. Codes change every 30 seconds: use the one shown now.', over: false };
  return { text: `The server could not check the code (${status}). Try again.`, over: false };
}
