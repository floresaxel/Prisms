/** Better Auth client calls (§13) — plain fetch against the proxied API. */
import { codeRequest, codeTrouble, readSignIn, type SignInAnswer } from '@prisms/ui/model/two-step';

import { config } from './config';
import type { SessionAnswer, SessionUser } from './session-boot';

export type { SessionUser };

const api = config.apiBaseUrl;

/**
 * Who is signed in, as the server sees it.
 *
 * Only a real answer is one: a signed-out session comes back as `200 null`
 * (or a 401/403), and that is "signed out". Anything else — no network, a 5xx
 * while the API restarts — is "unknown", not "signed out": the app already on
 * screen from local data stays there rather than being thrown back to the
 * sign-in form by a server hiccup.
 */
export async function checkSession(doFetch: typeof fetch = fetch): Promise<SessionAnswer> {
  let res: Response;
  try {
    res = await doFetch(`${api}/api/auth/get-session`, { credentials: 'include' });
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

async function post(path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${api}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
}

async function fail(res: Response): Promise<never> {
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  throw new Error(body?.message ?? `request failed (${res.status})`);
}

/** The password. With two-step sign-in on, the answer is that a code comes next (`enterCode`). */
export async function signIn(email: string, password: string): Promise<SignInAnswer> {
  const res = await post('/api/auth/sign-in/email', { email, password });
  if (!res.ok) return fail(res);
  const answer = readSignIn(await res.json());
  if (answer === null) throw new Error('The server gave an answer this app does not know.');
  if (answer.kind === 'user') leaveSignOut(false);
  return answer;
}

/** A code was turned down; `over` when the password has to be given again first. */
export class CodeError extends Error {
  constructor(
    message: string,
    readonly over: boolean,
  ) {
    super(message);
  }
}

/** The code after the password: from the authenticator app, or a backup code. */
export async function enterCode(typed: string): Promise<SessionUser> {
  const { path, body } = codeRequest(typed);
  const res = await post(path, body);
  const said: unknown = await res.json().catch(() => null);
  const answer = res.ok ? readSignIn(said) : null;
  if (answer?.kind !== 'user') {
    const { text, over } = codeTrouble(res.status, said);
    throw new CodeError(text, over);
  }
  leaveSignOut(false);
  return answer.user;
}

export async function signUp(name: string, email: string, password: string): Promise<SessionUser> {
  const res = await post('/api/auth/sign-up/email', { name, email, password });
  if (!res.ok) return fail(res);
  leaveSignOut(false);
  return ((await res.json()) as { user: SessionUser }).user;
}

/** Set while the server still has to be told: the session is a cookie this page cannot remove by itself. */
const SIGN_OUT_LEFT = 'prisms.sign_out_left';
function leaveSignOut(left: boolean): void {
  try {
    if (left) localStorage.setItem(SIGN_OUT_LEFT, '1');
    else localStorage.removeItem(SIGN_OUT_LEFT);
  } catch {
    /* storage blocked: the caller has said so on screen */
  }
}

/** End the session. False when the server could not be told (V-17); it is then told on the next visit, see `bootSession`. */
export async function signOut(): Promise<boolean> {
  let told = false;
  try {
    const res = await post('/api/auth/sign-out', {}, AbortSignal.timeout(4000));
    told = res.ok || res.status === 401; // 401: there was no session left to end
  } catch {
    /* no network */
  }
  leaveSignOut(!told);
  return told;
}

/**
 * Who is signed in, as a page loads. Someone who signed out while the server was away is
 * signed out, though their cookie would still let them in: the server is told first, and
 * until it has been, nobody is.
 */
export async function bootSession(): Promise<SessionAnswer> {
  let left = false;
  try {
    left = localStorage.getItem(SIGN_OUT_LEFT) !== null;
  } catch {
    /* storage blocked */
  }
  if (left && !(await signOut())) return { kind: 'signed-out' };
  return checkSession();
}
