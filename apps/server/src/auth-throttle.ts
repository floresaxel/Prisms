/**
 * SEC-2/F1, V-12: the credential-endpoint brute-force throttle.
 *
 * better-auth ships its own per-IP limiter, but it FAILS OPEN: when it cannot
 * resolve a client IP it skips limiting entirely (`if (!ip) return null` in
 * dist/api/rate-limiter/index.mjs), and it is disabled outside production. This
 * limiter is the one we rely on — it is always on and it fails CLOSED.
 *
 * Two counts, and a request has to fit in both:
 *   - per client address, so one machine cannot guess fast;
 *   - per account (the email signed in to, or whose session is changing its password),
 *     so many machines cannot guess at one account together. Three times the first: a
 *     family behind one address should meet its own limit, not each other's, and
 *     whoever wants to lock an account out has to keep at it from several machines.
 */
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';

import { TRUSTED_CLIENT_IP_HEADER } from './auth';
import { isLoopbackAddress, isThisComputer } from './local-dev';
import { createRateLimiter } from './rate-limit';

/**
 * The better-auth 1.7 routes that take a password or a sign-in code, check one, or send mail about one.
 * /get-session is polled by every client on load and must not be rate-limited.
 */
export const CREDENTIAL_PATHS = [
  'sign-in',
  'sign-up',
  'change-password',
  'change-email',
  'forget-password', // what /request-password-reset was called before 1.4
  'request-password-reset',
  'reset-password',
  'verify-password',
  'delete-user',
  'send-verification-email',
  'verify-email',
  'two-factor',
] as const;

/** Whose client address may be believed when a proxy states it (env TRUST_PROXY). */
export type TrustProxy = 'any' | 'loopback' | false;

/** How many times the per-address limit one account may see, over all addresses. */
export const ACCOUNT_LIMIT_FACTOR = 3;

/**
 * Whether this path is one of CREDENTIAL_PATHS, read the way a lenient router might:
 * `%2D` for a dash, doubled slashes, capitals. What cannot be decoded counts as one.
 */
export function isCredentialPath(pathname: string): boolean {
  let path = pathname;
  try {
    for (let i = 0; i < 3 && path.includes('%'); i += 1) path = decodeURIComponent(path);
  } catch {
    return true;
  }
  path = path.toLowerCase();
  return CREDENTIAL_PATHS.some((verb) => path.includes(verb));
}

/** The address of whoever holds the connection, or null (in-process calls have none). */
export function socketAddress(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/**
 * The client's address. The header is believed only when TRUST_PROXY says there is a proxy
 * that overwrites it (never a client-suppliable XFF list); otherwise it is whoever holds
 * the connection. Null when neither is known.
 */
export function clientAddress(c: Context, trustProxy: TrustProxy, peer: string | null = socketAddress(c)): string | null {
  const believed = trustProxy === 'any' || (trustProxy === 'loopback' && isLoopbackAddress(peer));
  return (believed && c.req.header(TRUSTED_CLIENT_IP_HEADER)?.trim()) || peer;
}

export interface AuthThrottleOptions {
  /** Per client address, per window. */
  limit: number;
  windowMs: number;
  trustProxy: TrustProxy;
  /** Local development: programs on this computer, speaking for themselves, are not counted (local-dev.ts). */
  exemptThisComputer?: boolean;
  /** Who the request's session belongs to, for the routes that name no email. */
  sessionUserId?: (headers: Headers) => Promise<string | null>;
  /** One line, once per process, when the throttle runs in a degraded mode. */
  warn?: (line: string) => void;
  /** Tests: the peer's address, where there is no socket. */
  peerAddress?: (c: Context) => string | null;
}

/** The email a request signs in to or asks mail for, if it names one. Reads a copy: the handler still gets the body. */
async function emailOf(request: Request): Promise<string | null> {
  if (!(request.headers.get('content-type') ?? '').includes('json')) return null;
  try {
    const { email } = (await request.clone().json()) as { email?: unknown };
    return typeof email === 'string' && email.length <= 320 ? email.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

export function createAuthThrottle(options: AuthThrottleOptions): MiddlewareHandler {
  const { limit, windowMs, trustProxy } = options;
  const limiter = createRateLimiter({ limit, windowMs });
  const warned = new Set<string>();
  const warnOnce = (msg: string): void => {
    if (warned.has(msg)) return;
    warned.add(msg);
    options.warn?.(JSON.stringify({ msg, limit }));
  };

  return async (c, next) => {
    if (!isCredentialPath(new URL(c.req.url).pathname)) return next();

    const peer = options.peerAddress ? options.peerAddress(c) : socketAddress(c);
    if (options.exemptThisComputer && isThisComputer(peer, (name) => c.req.header(name))) return next();
    const address = clientAddress(c, trustProxy, peer);
    // Make the degraded modes diagnosable: a shared bucket produces 429s that look
    // inexplicable ("I only signed in twice") unless you know callers are counted together.
    if (address === null) {
      warnOnce('no client address — credential throttling is falling back to a SINGLE shared bucket for all callers (SEC-2).');
    } else if (trustProxy === false && c.req.header(TRUSTED_CLIENT_IP_HEADER)) {
      warnOnce(`${TRUSTED_CLIENT_IP_HEADER} is being ignored: everyone behind that proxy shares one bucket. If the proxy overwrites the header, set TRUST_PROXY=1 (V-12).`);
    }

    // Over-throttling (one bucket for all) is a UX annoyance; skipping the limit leaves
    // password guessing unbounded. So the unknown share a bucket.
    const limited = (key: string, max?: number): Response | null => {
      const res = limiter.consume(key, 1, max);
      if (res.allowed) return null;
      c.header('Retry-After', String(res.retryAfterSeconds));
      return c.json({ error: 'E_RATE_LIMITED', retry_after_seconds: res.retryAfterSeconds }, 429);
    };
    const byAddress = limited(`auth-ip:${address ?? 'unknown-peer'}`);
    if (byAddress) return byAddress;

    const email = c.req.method === 'POST' ? await emailOf(c.req.raw) : null;
    const userId = email === null ? await options.sessionUserId?.(c.req.raw.headers) : null;
    const account = email !== null ? `auth-email:${email}` : userId ? `auth-user:${userId}` : null;
    const byAccount = account === null ? null : limited(account, limit * ACCOUNT_LIMIT_FACTOR);
    return byAccount ?? next();
  };
}
