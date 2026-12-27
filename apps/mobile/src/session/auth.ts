/**
 * Better Auth client calls (§13) — plain fetch against the paired server. The
 * session itself is a cookie in the phone's own cookie store, never in JS.
 */
import type { SessionAnswer, SessionUser } from '@prisms/ui/model/session-boot';

import { MAY_BE_BARRED } from './barred';
import { fetchWithin } from './server';

export type { SessionUser };

const WAIT_MS = 12_000;

/**
 * Who is signed in, as the server sees it. Only a real answer is one: no network,
 * or an API that is restarting, is "unknown" and not "signed out", so the app
 * already on screen from local data stays there.
 */
export async function checkSession(origin: string): Promise<SessionAnswer> {
  let res: Response;
  try {
    res = await fetchWithin(WAIT_MS, `${origin}/api/auth/get-session`, { credentials: 'include' });
  } catch {
    return { kind: 'unknown' };
  }
  if (res.status === 401 || res.status === 403) return { kind: 'signed-out' };
  if (!res.ok) return { kind: 'unknown' };
  try {
    const body = (await res.json()) as { user?: SessionUser } | null;
    return body?.user ? { kind: 'user', user: body.user } : { kind: 'signed-out' };
  } catch {
    return { kind: 'unknown' };
  }
}

async function post(origin: string, path: string, payload: unknown): Promise<Response> {
  try {
    return await fetchWithin(WAIT_MS, `${origin}${path}`, {
      method: 'POST',
      credentials: 'include',
      // a browser states where a page came from by itself; here the app does
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(`Can't reach your computer. Check that it is on, that Prisms is running there, and that this phone is on the same Wi-Fi.${MAY_BE_BARRED}`);
  }
}

async function userFrom(res: Response): Promise<SessionUser> {
  const body = (await res.json().catch(() => null)) as { message?: string; user?: SessionUser } | null;
  if (res.ok && body?.user) return { id: body.user.id, email: body.user.email, name: body.user.name };
  if (res.status === 429) throw new Error('Too many tries. Wait a minute, then try again.');
  if (res.status === 401) throw new Error('That email and password do not match an account.');
  throw new Error(body?.message ?? `The server said no (${res.status}).`);
}

export const signIn = async (origin: string, email: string, password: string): Promise<SessionUser> =>
  userFrom(await post(origin, '/api/auth/sign-in/email', { email, password }));

/** Best effort: signing out must work with the computer off too. */
export async function signOut(origin: string): Promise<void> {
  await post(origin, '/api/auth/sign-out', {}).catch(() => undefined);
}
